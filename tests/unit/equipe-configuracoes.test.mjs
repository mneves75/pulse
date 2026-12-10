// Equipe e configurações: acessos, senhas, anexos e serviços.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import { backfillClinicMembers } from "../../server/db.mjs";
import { bootApp, OWNER, entrarComoDemo, criarIntruso, desligarDemo, criarDona, configurarWhatsAppMeta } from "./helpers/app.mjs";

const ctx = await bootApp();
const { db, BASE, httpJson, loginAs } = ctx;
after(() => ctx.close());

const owner = OWNER;
let adminCookie = "";
let clinicA = null;
let adminProfessionalId = null;
let intruder = null;
let ownerCookie = "";
let waToken = "";

before(async () => {
  ({ adminCookie, clinicA, adminProfessionalId } = await entrarComoDemo(ctx));
  intruder = criarIntruso(ctx);
  desligarDemo(ctx);
  ownerCookie = await criarDona(ctx, clinicA);
  waToken = await configurarWhatsAppMeta(ctx, ownerCookie);
});

test("Equipes: recepcao -> dentista -> desfecho -> recepcao, exames com recado, cada um no seu quadrado", async () => {
  const H = { "Content-Type": "application/json", Cookie: ownerCookie };
  const mk = async (name, email) => {
    const r = await httpJson("/api/admin/whatsapp/team/members", { method: "POST", headers: H, body: JSON.stringify({ name, email, password: "senha-inicial-forte" }) });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    return db.prepare("SELECT id FROM users WHERE email = ?").get(email).id;
  };
  const ritaId = await mk("Rita Recepção", "rita@clinica-a.com");
  const caioId = await mk("Dr. Caio", "caio@clinica-a.com");
  const liaId = await mk("Lia ASB", "lia@clinica-a.com");
  // Cadastro da agenda que ainda nao e de ninguem (o da dona ja esta ligado a ela).
  const prof = db
    .prepare("SELECT id, specialty_key FROM professionals p WHERE clinic_id = ? AND active = 1 AND NOT EXISTS (SELECT 1 FROM clinic_members m WHERE m.professional_id = p.id) ORDER BY created_at LIMIT 1")
    .get(clinicA.id);
  const service = db.prepare("SELECT id, price_cents FROM services WHERE clinic_id = ? AND price_cents > 0 LIMIT 1").get(clinicA.id);

  // Acessos: dentista sem cadastro na agenda ganha um na hora, com o nome dele; dono nunca perde a gestao.
  const badSpecialty = await httpJson(`/api/admin/acessos/${caioId}`, { method: "PUT", headers: H, body: JSON.stringify({ accesses: ["profissional"], specialtyKey: "cardiologia" }) });
  assert.equal(badSpecialty.status, 400);
  assert.equal(badSpecialty.json.code, "INVALID_SPECIALTY");
  const noProf = await httpJson(`/api/admin/acessos/${caioId}`, { method: "PUT", headers: H, body: JSON.stringify({ accesses: ["profissional"], specialtyKey: "endodontia", councilUf: "DF", councilNumber: "54321" }) });
  assert.equal(noProf.status, 200, JSON.stringify(noProf.json));
  assert.equal(noProf.json.professionalCreated, true);
  const autoProf = db.prepare("SELECT * FROM professionals WHERE id = ?").get(noProf.json.professionalId);
  assert.equal(autoProf.name, "Dr. Caio");
  assert.equal(autoProf.clinic_id, clinicA.id);
  assert.equal(autoProf.role, "Cirurgião-dentista");
  assert.equal(autoProf.specialty_key, "endodontia");
  assert.equal(autoProf.registry, "CRO-DF 54321");
  const again = await httpJson(`/api/admin/acessos/${caioId}`, { method: "PUT", headers: H, body: JSON.stringify({ accesses: ["profissional", "enfermagem"] }) });
  assert.equal(again.json.professionalId, autoProf.id, "Salvar de novo nao cria outro cadastro");
  assert.equal(again.json.professionalCreated, false);
  const takenByCaio = await httpJson(`/api/admin/acessos/${liaId}`, { method: "PUT", headers: H, body: JSON.stringify({ accesses: ["profissional"], professionalId: autoProf.id, specialtyKey: autoProf.specialty_key }) });
  assert.equal(takenByCaio.status, 400, "Um cadastro da agenda e de uma pessoa so");
  db.prepare("DELETE FROM professionals WHERE id = ?").run(autoProf.id);
  assert.equal((await httpJson(`/api/admin/acessos/${caioId}`, { method: "PUT", headers: H, body: JSON.stringify({ accesses: ["profissional"], professionalId: prof.id, specialtyKey: prof.specialty_key }) })).status, 200);
  assert.equal((await httpJson(`/api/admin/acessos/${liaId}`, { method: "PUT", headers: H, body: JSON.stringify({ accesses: ["enfermagem"] }) })).status, 200);
  const ownerId = db.prepare("SELECT id FROM users WHERE email = ?").get(owner.email).id;
  assert.equal((await httpJson(`/api/admin/acessos/${ownerId}`, { method: "PUT", headers: H, body: JSON.stringify({ accesses: ["recepcao"] }) })).status, 400);

  const rita = await loginAs("rita@clinica-a.com", "senha-inicial-forte");
  const caio = await loginAs("caio@clinica-a.com", "senha-inicial-forte");
  const lia = await loginAs("lia@clinica-a.com", "senha-inicial-forte");
  assert.deepEqual(caio.json.clinics.find((c) => c.id === clinicA.id).accesses, ["profissional"]);
  const HR = { "Content-Type": "application/json", Cookie: rita.cookie };
  const HC = { "Content-Type": "application/json", Cookie: caio.cookie };
  const HL = { "Content-Type": "application/json", Cookie: lia.cookie };

  // Cada um no seu quadrado.
  for (const [hdr, url] of [
    [HC, "/api/admin/finance/summary"],
    [HC, "/api/admin/whatsapp/conversations"],
    [HL, "/api/admin/overview"],
    [HR, "/api/admin/acessos"],
  ]) {
    assert.equal((await httpJson(url, { headers: hdr })).status, 403, url);
  }

  // 1) Recepcao poe na fila quem chegou sem hora marcada.
  const add = await httpJson("/api/admin/fila", {
    method: "POST",
    headers: HR,
    body: JSON.stringify({ name: "Joana Demanda", phone: "(61) 90000-1234", professionalId: prof.id, serviceId: service.id, queixa: "Dor de dente" }),
  });
  assert.equal(add.status, 201, JSON.stringify(add.json));
  const item = add.json.item;
  assert.equal(item.status, "waiting");
  assert.equal(item.chiefComplaint, "", "recepcao nao ve a queixa");
  assert.equal((await httpJson(`/api/admin/fila/${item.id}/finalizar`, { method: "POST", headers: HR, body: "{}" })).status, 403);
  // Escuta inicial/classificação de risco saíram (eram da enfermagem): a rota não existe.
  assert.equal((await httpJson(`/api/admin/fila/${item.id}/escuta`, { method: "POST", headers: HL, body: "{}" })).status, 404);

  // 2) Auxiliar e dentista veem a queixa; o dentista só a fila dele e sem dinheiro.
  const filaLia = (await httpJson("/api/admin/fila", { headers: HL })).json.items.find((i) => i.id === item.id);
  assert.equal(filaLia.chiefComplaint, "Dor de dente");
  const filaCaio = (await httpJson("/api/admin/fila?mine=1", { headers: HC })).json;
  assert.ok(filaCaio.items.every((i) => i.professional.id === prof.id), "Minha fila: so os pacientes dele");
  assert.equal(filaCaio.items.find((i) => i.id === item.id).chiefComplaint, "Dor de dente");
  assert.equal(filaCaio.items[0].priceCents, null, "dentista nao ve dinheiro na fila");

  // 3) Dentista chama (TV), atende, pede exame e finaliza com retorno.
  assert.equal((await httpJson(`/api/admin/fila/${item.id}/chamar`, { method: "POST", headers: HC, body: "{}" })).json.item.status, "called");
  assert.equal((await httpJson(`/api/admin/fila/${item.id}/iniciar`, { method: "POST", headers: HC, body: "{}" })).json.item.status, "in_progress");
  const ex = await httpJson("/api/admin/exames", { method: "POST", headers: HC, body: JSON.stringify({ patientId: item.patient.id, names: ["Hemograma", "Ferritina"], appointmentId: item.id }) });
  assert.equal(ex.status, 201);
  const fin = await httpJson(`/api/admin/fila/${item.id}/finalizar`, { method: "POST", headers: HC, body: JSON.stringify({ tipo: "retorno", retornoDias: 30, recado: "Trazer os exames" }) });
  assert.equal(fin.json.item.status, "completed");
  assert.equal((await httpJson(`/api/admin/fila/${item.id}/finalizar`, { method: "POST", headers: HC, body: "{}" })).status, 409, "nao finaliza duas vezes");

  // 4) Recepcao recebe as tarefas: agendar retorno e receber pela consulta.
  let tasks = (await httpJson("/api/admin/tarefas", { headers: HR })).json.tasks.filter((t) => t.appointmentId === item.id);
  const ret = tasks.find((t) => t.kind === "agendar_retorno");
  assert.ok(ret && ret.detail === "Trazer os exames" && ret.dueDate, JSON.stringify(tasks));
  const cobrar = tasks.find((t) => t.kind === "cobrar");
  assert.equal(cobrar.amountCents, service.price_cents);
  assert.equal((await httpJson("/api/admin/tarefas", { headers: HC })).status, 403);
  const pay = await httpJson(`/api/admin/fila/${item.id}/pagamento`, { method: "POST", headers: HR, body: JSON.stringify({ method: "pix", amountCents: cobrar.amountCents }) });
  assert.equal(pay.status, 201);
  tasks = (await httpJson("/api/admin/tarefas", { headers: HR })).json.tasks;
  assert.ok(tasks.find((t) => t.id === cobrar.id).doneAt, "cobranca baixada");
  assert.equal(db.prepare("SELECT status FROM transactions WHERE id = ?").get(pay.json.transactionId).status, "paid");

  // 5) Exame: recepcao registra a chegada (com PDF), nao abre o resultado; medico avalia e deixa recado.
  const [hemo, ferr] = ex.json.exams;
  const fake = await httpJson(`/api/admin/exames/${hemo.id}/chegou`, {
    method: "POST",
    headers: HR,
    body: JSON.stringify({ file: { name: "x.pdf", mime: "application/pdf", dataBase64: Buffer.from("MZ executavel").toString("base64") } }),
  });
  assert.equal(fake.status, 400, "arquivo que nao e PDF de verdade e recusado");
  const arr = await httpJson(`/api/admin/exames/${hemo.id}/chegou`, {
    method: "POST",
    headers: HR,
    body: JSON.stringify({ file: { name: "hemograma.pdf", mime: "application/pdf", dataBase64: Buffer.from("%PDF-1.4 hemoglobina 9,1").toString("base64") } }),
  });
  assert.equal(arr.status, 200);
  assert.equal(arr.json.exam.status, "chegou");
  assert.equal(arr.json.exam.fileName, "", "recepcao nao ve nem o nome do arquivo");
  assert.equal((await httpJson(`/api/admin/exames/${hemo.id}/arquivo`, { headers: HR })).status, 403);
  const fileCaio = await httpJson(`/api/admin/exames/${hemo.id}/arquivo`, { headers: HC });
  assert.equal(fileCaio.status, 200);
  assert.ok(fileCaio.text.includes("hemoglobina"));
  assert.equal((await httpJson(`/api/admin/exames/${hemo.id}/entregue`, { method: "POST", headers: HR, body: "{}" })).status, 409, "so entrega depois da avaliacao");
  assert.equal((await httpJson(`/api/admin/exames/${hemo.id}/avaliar`, { method: "POST", headers: HR, body: "{}" })).status, 403);
  const av = await httpJson(`/api/admin/exames/${hemo.id}/avaliar`, {
    method: "POST",
    headers: HC,
    body: JSON.stringify({ resultNote: "Hb 9,1: anemia ferropriva", recado: "Agendar retorno esta semana", acao: "agendar_retorno" }),
  });
  assert.equal(av.json.exam.resultNote, "Hb 9,1: anemia ferropriva");
  const examsRita = (await httpJson(`/api/admin/exames?patientId=${item.patient.id}`, { headers: HR })).json.exams;
  const hemoRita = examsRita.find((e) => e.id === hemo.id);
  assert.equal(hemoRita.recado, "Agendar retorno esta semana");
  assert.equal(hemoRita.resultNote, "", "recepcao ve o recado, nunca o resultado");
  assert.ok(!JSON.stringify(examsRita).includes("anemia"));
  assert.equal(examsRita.find((e) => e.id === ferr.id).status, "pedido");
  tasks = (await httpJson("/api/admin/tarefas", { headers: HR })).json.tasks;
  assert.ok(tasks.some((t) => t.examId === hemo.id && t.kind === "exame_retorno" && !t.doneAt));
  assert.equal((await httpJson(`/api/admin/exames/${hemo.id}/entregue`, { method: "POST", headers: HR, body: "{}" })).status, 200);
  tasks = (await httpJson("/api/admin/tarefas", { headers: HR })).json.tasks;
  assert.ok(tasks.find((t) => t.examId === hemo.id).doneAt, "entregar fecha a tarefa do exame");

  // 6) Medico e enfermagem nao entram na distribuicao automatica do WhatsApp.
  const teamNow = (await httpJson("/api/admin/whatsapp/team", { headers: { Cookie: ownerCookie } })).json;
  assert.deepEqual(teamNow.members.find((m) => m.id === caioId).accesses, ["profissional"]);

  // 7) Outra clinica nao mexe na fila desta.
  const intruderNow = (await loginAs("intruso@teste.com", "nova-senha-bem-forte")).cookie;
  const cross = await httpJson(`/api/admin/fila/${item.id}/chamar`, { method: "POST", headers: { "Content-Type": "application/json", Cookie: intruderNow, "X-Clinic-Id": clinicA.id }, body: "{}" });
  assert.equal(cross.status, 403);
  const crossOwn = await httpJson(`/api/admin/exames/${hemo.id}/arquivo`, { headers: { Cookie: intruderNow } });
  assert.equal(crossOwn.status, 404, "na propria clinica dele o exame nao existe");
});

test("Configurações: dono cadastra, troca senha e apaga funcionário; recepção não mexe no WhatsApp; modo visitante", async () => {
  const H = { "Content-Type": "application/json", Cookie: ownerCookie };
  const prof = db.prepare("SELECT id FROM professionals WHERE clinic_id = ? AND active = 1 LIMIT 1").get(clinicA.id);

  // Cadastro: validações e só o dono põe alguém na gestão.
  assert.equal((await httpJson("/api/admin/acessos", { method: "POST", headers: H, body: JSON.stringify({ name: "X", email: "x@clinica-a.com", password: "curta", accesses: ["recepcao"] }) })).status, 400, "senha fraca");
  assert.equal((await httpJson("/api/admin/acessos", { method: "POST", headers: H, body: JSON.stringify({ name: "X", email: "x@clinica-a.com", password: "senha-inicial-forte", accesses: [] }) })).status, 400, "sem equipe");
  const bia = await httpJson("/api/admin/acessos", { method: "POST", headers: H, body: JSON.stringify({ name: "Bia Recepção", email: "bia@clinica-a.com", password: "senha-inicial-forte", accesses: ["recepcao"] }) });
  assert.equal(bia.status, 201, JSON.stringify(bia.json));
  assert.equal((await httpJson("/api/admin/acessos", { method: "POST", headers: H, body: JSON.stringify({ name: "Bia", email: "bia@clinica-a.com", password: "senha-inicial-forte", accesses: ["recepcao"] }) })).status, 409, "e-mail repetido");
  const gil = await httpJson("/api/admin/acessos", { method: "POST", headers: H, body: JSON.stringify({ name: "Gil Gestor", email: "gil@clinica-a.com", password: "senha-inicial-forte", accesses: ["gestao"] }) });
  assert.equal(gil.status, 201, "o dono cadastra a gestão");
  const gilLogin = await loginAs("gil@clinica-a.com", "senha-inicial-forte");
  const HG = { "Content-Type": "application/json", Cookie: gilLogin.cookie };
  assert.equal((await httpJson("/api/admin/acessos", { method: "POST", headers: HG, body: JSON.stringify({ name: "Outro", email: "outro@clinica-a.com", password: "senha-inicial-forte", accesses: ["gestao"] }) })).status, 403, "gestor não cria gestor");
  const ownerId = db.prepare("SELECT id FROM users WHERE email = ?").get(owner.email).id;
  assert.equal((await httpJson(`/api/admin/acessos/${ownerId}`, { method: "DELETE", headers: HG })).status, 403, "ninguém apaga o dono");
  assert.equal((await httpJson(`/api/admin/acessos/${gil.json.id}/senha`, { method: "PUT", headers: HG, body: JSON.stringify({ password: "outra-senha-forte" }) })).status, 400, "a própria senha é pelo perfil");

  // Recepção trabalha, mas não mexe na configuração do WhatsApp nem da IA.
  const biaLogin = await loginAs("bia@clinica-a.com", "senha-inicial-forte");
  assert.equal(biaLogin.status, 200);
  const HB = { "Content-Type": "application/json", Cookie: biaLogin.cookie };
  assert.equal((await httpJson("/api/admin/whatsapp/status", { headers: HB })).status, 200, "recepção vê se está conectado");
  for (const [method, url] of [
    ["GET", "/api/admin/whatsapp/config"],
    ["PUT", "/api/admin/whatsapp/config"],
    ["POST", "/api/admin/whatsapp/provider"],
    ["POST", "/api/admin/whatsapp/connect"],
    ["POST", "/api/admin/whatsapp/disconnect"],
    ["POST", "/api/admin/whatsapp/webhook-token/rotate"],
    ["GET", "/api/admin/whatsapp/ai"],
    ["PUT", "/api/admin/whatsapp/ai/settings"],
    ["GET", "/api/admin/acessos"],
    ["POST", "/api/admin/acessos"],
  ]) {
    const r = await httpJson(url, { method, headers: HB, ...(method === "GET" ? {} : { body: "{}" }) });
    assert.equal(r.status, 403, `recepção barrada em ${method} ${url}`);
  }

  // Trocar senha: a sessão antiga cai e a senha nova vale.
  assert.equal((await httpJson(`/api/admin/acessos/${bia.json.id}/senha`, { method: "PUT", headers: H, body: JSON.stringify({ password: "curta" }) })).status, 400);
  assert.equal((await httpJson(`/api/admin/acessos/${bia.json.id}/senha`, { method: "PUT", headers: H, body: JSON.stringify({ password: "senha-nova-da-bia" }) })).status, 200);
  assert.equal((await httpJson("/api/admin/context", { headers: HB })).status, 401, "sessão antiga derrubada");
  assert.equal((await loginAs("bia@clinica-a.com", "senha-inicial-forte")).status, 401, "senha velha não entra");
  assert.equal((await loginAs("bia@clinica-a.com", "senha-nova-da-bia")).status, 200, "senha nova entra");

  // Quem trabalha em outra clínica: entra aqui com a conta dele, mas a senha só ele troca.
  const link = await httpJson("/api/admin/acessos", { method: "POST", headers: H, body: JSON.stringify({ name: "Intruso", email: "intruso@teste.com", password: "", accesses: ["recepcao"] }) });
  assert.equal(link.status, 201, JSON.stringify(link.json));
  assert.equal((await httpJson(`/api/admin/acessos/${link.json.id}/senha`, { method: "PUT", headers: H, body: JSON.stringify({ password: "tomei-sua-conta-123" }) })).status, 403, "não toma conta de outra clínica");
  assert.equal((await loginAs("intruso@teste.com", "nova-senha-bem-forte")).status, 200, "a senha dele continua a mesma");
  assert.equal((await httpJson(`/api/admin/acessos/${link.json.id}`, { method: "DELETE", headers: H })).status, 200);
  assert.equal((await loginAs("intruso@teste.com", "nova-senha-bem-forte")).status, 200, "sair desta clínica não desativa a conta dele na outra");

  // Apagar: sai da clínica, é desconectada e não entra mais.
  const del = await httpJson(`/api/admin/acessos/${bia.json.id}`, { method: "DELETE", headers: H });
  assert.equal(del.status, 200);
  assert.equal(del.json.deactivated, true);
  assert.equal((await loginAs("bia@clinica-a.com", "senha-nova-da-bia")).status, 401, "apagada não entra");
  assert.ok(!db.prepare("SELECT 1 FROM clinic_members WHERE user_id = ?").get(bia.json.id));
  backfillClinicMembers(db); // o que roda a cada vez que o servidor sobe
  assert.ok(!db.prepare("SELECT 1 FROM clinic_members WHERE user_id = ?").get(bia.json.id), "apagada não volta quando o servidor reinicia");

  // Modo visitante: o dono vê como a recepção (sem dado clínico) e nada é gravado.
  const pac = db.prepare("SELECT id FROM patients WHERE clinic_id = ? LIMIT 1").get(clinicA.id);
  db.prepare("UPDATE patients SET allergies = 'Penicilina' WHERE id = ?").run(pac.id);
  const HV = { ...H, "X-Pulso-Ver-Como": "recepcao" };
  const fichaVisitante = await httpJson(`/api/admin/patients/${pac.id}`, { headers: HV });
  assert.equal(fichaVisitante.status, 200);
  assert.ok(!JSON.stringify(fichaVisitante.json).includes("Penicilina"), "como recepção, sem alergia");
  assert.ok(JSON.stringify((await httpJson(`/api/admin/patients/${pac.id}`, { headers: H })).json).includes("Penicilina"), "como dono, com alergia");
  assert.equal((await httpJson("/api/admin/finance/summary", { headers: HV })).status, 403, "como recepção, sem financeiro");
  assert.equal((await httpJson("/api/admin/acessos", { headers: HV })).status, 403, "como recepção, sem configurações");
  const grava = await httpJson("/api/admin/fila", { method: "POST", headers: HV, body: JSON.stringify({ name: "Teste", professionalId: prof.id }) });
  assert.equal(grava.status, 403);
  assert.equal(grava.json.code, "VISITOR_READ_ONLY");
  assert.equal((await httpJson("/api/admin/fila", { headers: { ...H, "X-Pulso-Ver-Como": "profissional" } })).status, 200, "como consultório");
  // Só a gestão usa o modo visitante.
  const rec = await loginAs("rita@clinica-a.com", "senha-inicial-forte");
  assert.equal((await httpJson("/api/admin/fila", { headers: { Cookie: rec.cookie, "X-Pulso-Ver-Como": "enfermagem" } })).status, 403, "recepção não vira enfermagem");
});

test("Anexos do atendimento: médico anexa foto/PDF, arquivo falso é barrado, recepção não vê, servido em caixa de areia", async () => {
  const H = { "Content-Type": "application/json", Cookie: ownerCookie };
  const pac = db.prepare("SELECT id FROM patients WHERE clinic_id = ? LIMIT 1").get(clinicA.id);
  const caio = await loginAs("caio@clinica-a.com", "senha-inicial-forte");
  const HC = { "Content-Type": "application/json", Cookie: caio.cookie };
  const pdf = Buffer.from("%PDF-1.4\n1 0 obj\n").toString("base64");
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]).toString("base64");
  const html = Buffer.from("<html><script>alert(1)</script></html>").toString("base64");

  const up = await httpJson("/api/admin/anexos", { method: "POST", headers: HC, body: JSON.stringify({ patientId: pac.id, file: { name: "laudo.pdf", mime: "application/pdf", dataBase64: pdf } }) });
  assert.equal(up.status, 201, JSON.stringify(up.json));
  const foto = await httpJson("/api/admin/anexos", { method: "POST", headers: HC, body: JSON.stringify({ patientId: pac.id, file: { name: "../../ferida.png", mime: "image/png", dataBase64: png } }) });
  assert.equal(foto.status, 201);
  assert.ok(!foto.json.anexo.fileName.includes("/"), "nome sem caminho");
  const falso = await httpJson("/api/admin/anexos", { method: "POST", headers: HC, body: JSON.stringify({ patientId: pac.id, file: { name: "x.pdf", mime: "application/pdf", dataBase64: html } }) });
  assert.equal(falso.status, 400, "HTML fingindo ser PDF");
  assert.equal((await httpJson("/api/admin/anexos", { method: "POST", headers: HC, body: JSON.stringify({ patientId: pac.id, file: { name: "x.html", mime: "text/html", dataBase64: html } }) })).status, 400);

  const lista = await httpJson(`/api/admin/anexos?patientId=${pac.id}`, { headers: H });
  assert.equal(lista.status, 200);
  assert.ok(lista.json.anexos.length >= 2);

  const arq = await fetch(`${BASE}/api/admin/anexos/${up.json.anexo.id}/arquivo`, { headers: { Cookie: caio.cookie } });
  assert.equal(arq.status, 200);
  assert.match(arq.headers.get("content-security-policy") || "", /sandbox/);
  assert.equal(arq.headers.get("x-content-type-options"), "nosniff");

  // Recepção não vê nem anexa; outra clínica não acha.
  const rita = await loginAs("rita@clinica-a.com", "senha-inicial-forte");
  const HR = { "Content-Type": "application/json", Cookie: rita.cookie };
  assert.equal((await httpJson(`/api/admin/anexos?patientId=${pac.id}`, { headers: HR })).status, 403);
  assert.equal((await fetch(`${BASE}/api/admin/anexos/${up.json.anexo.id}/arquivo`, { headers: { Cookie: rita.cookie } })).status, 403);
  assert.equal((await httpJson("/api/admin/anexos", { method: "POST", headers: HR, body: JSON.stringify({ patientId: pac.id, file: { name: "a.pdf", mime: "application/pdf", dataBase64: pdf } }) })).status, 403);
  const intruso = await loginAs("intruso@teste.com", "nova-senha-bem-forte");
  assert.equal((await fetch(`${BASE}/api/admin/anexos/${up.json.anexo.id}/arquivo`, { headers: { Cookie: intruso.cookie } })).status, 404);

  // Apagar: quem anexou ou a gestão; outra pessoa da equipe clínica não.
  const lia = await loginAs("lia@clinica-a.com", "senha-inicial-forte");
  assert.equal((await httpJson(`/api/admin/anexos/${up.json.anexo.id}`, { method: "DELETE", headers: { "Content-Type": "application/json", Cookie: lia.cookie } })).status, 403);
  assert.equal((await httpJson(`/api/admin/anexos/${up.json.anexo.id}`, { method: "DELETE", headers: HC })).status, 200);
  assert.equal((await httpJson(`/api/admin/anexos/${foto.json.anexo.id}`, { method: "DELETE", headers: H })).status, 200, "a gestão apaga");
  assert.equal((await fetch(`${BASE}/api/admin/anexos/${up.json.anexo.id}/arquivo`, { headers: { Cookie: caio.cookie } })).status, 404);
});

test("Serviços: sem código SUS, apagar com histórico só desativa; dentista novo ganha cadastro na agenda com especialidade do CFO e CRO", async () => {
  const H = { "Content-Type": "application/json", Cookie: ownerCookie };
  const ok = await httpJson("/api/admin/studio/services", {
    method: "POST",
    headers: H,
    body: JSON.stringify({ name: "Clareamento de consultório", durationMin: 60, priceCents: 90000, sigtapCode: "03.01.01.007-2" }),
  });
  assert.equal(ok.status, 201, JSON.stringify(ok.json));
  assert.ok(!("sigtapCode" in ok.json.service), "serviço não guarda mais código SUS");
  const keep = await httpJson(`/api/admin/studio/services/${ok.json.service.id}`, { method: "PUT", headers: H, body: JSON.stringify({ priceCents: 95000 }) });
  assert.equal(keep.status, 200, keep.text);
  assert.equal(keep.json.service.priceCents, 95000);

  // O prontuário (consultório) e a recepção leem os serviços; não editam.
  const caio = await loginAs("caio@clinica-a.com", "senha-inicial-forte");
  const lista = await httpJson("/api/admin/clinic-services", { headers: { Cookie: caio.cookie } });
  assert.equal(lista.status, 200);
  assert.ok(lista.json.services.some((sv) => sv.id === ok.json.service.id));
  assert.equal((await httpJson("/api/admin/studio/services", { method: "POST", headers: { "Content-Type": "application/json", Cookie: caio.cookie }, body: JSON.stringify({ name: "X" }) })).status, 403);

  // Apagar serviço que já está na agenda só desativa.
  const usado = db.prepare("SELECT service_id FROM appointments WHERE clinic_id = ? AND service_id IS NOT NULL LIMIT 1").get(clinicA.id);
  const del = await httpJson(`/api/admin/studio/services/${usado.service_id}`, { method: "DELETE", headers: H });
  assert.equal(del.json.archived, true);
  assert.ok(db.prepare("SELECT 1 FROM services WHERE id = ? AND active = 0").get(usado.service_id), "continua no banco, desativado");
  db.prepare("UPDATE services SET active = 1 WHERE id = ?").run(usado.service_id);
  const delNovo = await httpJson(`/api/admin/studio/services/${ok.json.service.id}`, { method: "DELETE", headers: H });
  assert.equal(delNovo.json.archived, false, "Sem consulta: apaga de vez");

  // Funcionário novo do Consultório: o cadastro da agenda nasce junto, com nome, especialidade e CRO.
  const semEsp = await httpJson("/api/admin/acessos", {
    method: "POST",
    headers: H,
    body: JSON.stringify({ name: "Dentista Sem Título", email: "semesp@clinica-a.com", password: "senha-inicial-forte", accesses: ["profissional"] }),
  });
  assert.equal(semEsp.status, 201, JSON.stringify(semEsp.json));
  const semEspProf = db.prepare("SELECT role, specialty_key FROM professionals WHERE id = ?").get(semEsp.json.professionalId);
  assert.deepEqual({ ...semEspProf }, { role: "Cirurgião-dentista", specialty_key: "clinico_geral" }, "sem especialidade é clínico geral");
  const doc = await httpJson("/api/admin/acessos", {
    method: "POST",
    headers: H,
    body: JSON.stringify({ name: "Dra. Marta Lins", email: "marta@clinica-a.com", password: "senha-inicial-forte", accesses: ["profissional"], professionalRole: "Odontopediatra", specialtyKey: "odontopediatria", councilUf: "df", councilNumber: "12346" }),
  });
  assert.equal(doc.status, 201, JSON.stringify(doc.json));
  assert.equal(doc.json.professionalCreated, true);
  const marta = db.prepare("SELECT * FROM professionals WHERE id = ?").get(doc.json.professionalId);
  assert.equal(marta.name, "Dra. Marta Lins");
  assert.equal(marta.role, "Odontopediatra");
  assert.equal(marta.specialty_key, "odontopediatria");
  assert.equal(marta.council, "CRO");
  assert.equal(marta.registry, "CRO-DF 12346");
  assert.equal(marta.active, 1, "Já aparece na agenda e no site");
  assert.equal(db.prepare("SELECT professional_id FROM clinic_members WHERE user_id = ?").get(doc.json.id).professional_id, marta.id);
  // Senha fraca: nada é criado (nem o cadastro da agenda).
  const antes = db.prepare("SELECT COUNT(*) AS n FROM professionals WHERE clinic_id = ?").get(clinicA.id).n;
  const fraca = await httpJson("/api/admin/acessos", { method: "POST", headers: H, body: JSON.stringify({ name: "Dr. Fraco", email: "fraco@clinica-a.com", password: "123", accesses: ["profissional"], specialtyKey: "ortodontia" }) });
  assert.equal(fraca.status, 400);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM professionals WHERE clinic_id = ?").get(clinicA.id).n, antes);
  // Especialidade fora da lista do CFO ou UF inválida: recusa e não deixa cadastro solto.
  const novoProf = (extra) => httpJson("/api/admin/acessos", {
    method: "POST",
    headers: H,
    body: JSON.stringify({ name: "Dr. Teste CFO", email: `cfo-${Math.random().toString(36).slice(2)}@clinica-a.com`, password: "senha-inicial-forte", accesses: ["profissional"], ...extra }),
  });
  assert.equal((await novoProf({ specialtyKey: "cardiologia" })).json.code, "INVALID_SPECIALTY");
  assert.equal((await novoProf({ specialtyKey: "ortodontia", councilUf: "XX" })).json.code, "INVALID_UF");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM professionals WHERE clinic_id = ?").get(clinicA.id).n, antes);
  // Recepção não ganha cadastro na agenda.
  const rec = await httpJson("/api/admin/acessos", { method: "POST", headers: H, body: JSON.stringify({ name: "Rui Recepção", email: "rui@clinica-a.com", password: "senha-inicial-forte", accesses: ["recepcao"] }) });
  assert.equal(rec.status, 201);
  assert.equal(rec.json.professionalId, null);
  // A lista de CBO saiu com o SUS.
  assert.equal((await httpJson("/api/admin/cbos", { headers: H })).status, 404);

  // Editar depois pelo Estúdio: mesma regra; o prontuário e os acessos leem a ficha nova.
  const viaEstudio = await httpJson(`/api/admin/studio/professionals/${marta.id}`, { method: "PUT", headers: H, body: JSON.stringify({ specialtyKey: "ortodontia" }) });
  assert.equal(viaEstudio.status, 200, viaEstudio.text);
  assert.equal(viaEstudio.json.professional.specialtyKey, "ortodontia");
  const ruim = await httpJson(`/api/admin/studio/professionals/${marta.id}`, { method: "PUT", headers: H, body: JSON.stringify({ specialtyKey: "fisioterapia" }) });
  assert.equal(ruim.status, 400);
  assert.equal(ruim.json.code, "INVALID_SPECIALTY");
  assert.equal(db.prepare("SELECT specialty_key FROM professionals WHERE id = ?").get(marta.id).specialty_key, "ortodontia");
  const ctx = await httpJson("/api/admin/context", { headers: H });
  assert.equal(ctx.json.professionals.find((p) => p.id === marta.id)?.specialtyKey, "ortodontia", "prontuário lê a ficha nova");
  const naLista = (await httpJson("/api/admin/acessos", { headers: H })).json.professionals.find((p) => p.id === marta.id);
  assert.equal(naLista.registry, "CRO-DF 12346");
  assert.equal(naLista.councilUf, "DF");
  // Recepção não mexe em dados de profissional.
  const ruiLogin = await loginAs("rui@clinica-a.com", "senha-inicial-forte");
  const negado = await httpJson(`/api/admin/profissionais/${marta.id}/dados`, { method: "PUT", headers: { "Content-Type": "application/json", Cookie: ruiLogin.cookie }, body: JSON.stringify({ councilNumber: "1" }) });
  assert.equal(negado.status, 403);
});
