// Segurança: força bruta trava a conta.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { bootApp } from "./helpers/app.mjs";

const ctx = await bootApp();
const { httpJson, loginAs, createUserWithClinic } = ctx;
after(() => ctx.close());


test("Seguranca: forca bruta trava a conta e X-Forwarded-For forjado nao burla o limite", async () => {
  createUserWithClinic("alvo@teste.com", "senha-correta-do-alvo");
  for (let i = 0; i < 8; i++) {
    const r = await httpJson("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Forwarded-For": `10.0.0.${i}` },
      body: JSON.stringify({ email: "alvo@teste.com", password: `chute-${i}` }),
    });
    assert.equal(r.status, 401);
  }
  const locked = await loginAs("alvo@teste.com", "senha-correta-do-alvo");
  assert.equal(locked.status, 429, "Depois de 8 erros a conta trava, mesmo com a senha certa");

  const ghost = await loginAs("nao-existe@teste.com", "qualquer");
  assert.equal(ghost.status, 401);
  assert.equal(ghost.json.error, "E-mail ou senha incorretos.", "Mesma mensagem para e-mail inexistente");
});
