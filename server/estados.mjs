/**
 * Maquinas de estado explicitas do Pulso Odonto.
 * Cada entidade tem uma tabela declarativa estado -> evento -> proximo estado
 * e transicoes invalidas falham com HTTP 409 e mensagem clara em pt-BR.
 */

export class TransitionError extends Error {
  constructor(message, { machine, from, event, code = "INVALID_TRANSITION" } = {}) {
    super(message);
    this.name = "TransitionError";
    this.status = 409;
    this.code = code;
    this.machine = machine;
    this.from = from;
    this.event = event;
  }
}

export const MACHINES = {
  appointment: {
    label: "Atendimento",
    initial: "scheduled",
    states: [
      "scheduled",
      "confirmed",
      "waiting",
      "called",
      "in_progress",
      "completed",
      "no_show",
      "cancelled",
      "blocked",
    ],
    terminal: ["completed", "no_show", "cancelled", "blocked"],
    transitions: {
      scheduled: {
        confirm: "confirmed",
        reschedule: "confirmed",
        checkin: "waiting",
        call: "called",
        start: "in_progress",
        complete: "completed",
        no_show: "no_show",
        cancel: "cancelled",
        public_cancel: "cancelled",
      },
      confirmed: {
        confirm: "confirmed",
        reschedule: "confirmed",
        checkin: "waiting",
        call: "called",
        start: "in_progress",
        complete: "completed",
        no_show: "no_show",
        cancel: "cancelled",
        public_cancel: "cancelled",
      },
      waiting: {
        confirm: "waiting",
        call: "called",
        start: "in_progress",
        complete: "completed",
        no_show: "no_show",
        cancel: "cancelled",
      },
      called: {
        confirm: "called",
        call: "called",
        start: "in_progress",
        complete: "completed",
        no_show: "no_show",
        cancel: "cancelled",
      },
      in_progress: {
        complete: "completed",
        cancel: "cancelled",
      },
      completed: {},
      no_show: {},
      cancelled: {},
      blocked: {},
    },
  },

  deposit: {
    label: "Sinal Pix",
    initial: "pending",
    states: ["none", "waived", "pending", "reported", "paid", "cancelled"],
    terminal: ["none", "waived", "paid", "cancelled"],
    transitions: {
      none: {},
      waived: {},
      pending: {
        declare_pix: "reported",
        pay: "paid",
        cancel: "cancelled",
      },
      reported: {
        declare_pix: "reported",
        pay: "paid",
        cancel: "cancelled",
      },
      paid: {},
      cancelled: {},
    },
  },

  transaction: {
    label: "Lancamento financeiro",
    initial: "pending",
    states: ["pending", "paid", "cancelled"],
    terminal: ["paid", "cancelled"],
    transitions: {
      pending: {
        pay: "paid",
        cancel: "cancelled",
      },
      paid: {},
      cancelled: {},
    },
  },

  proposal: {
    label: "Proposta",
    initial: "sent",
    states: ["draft", "sent", "viewed", "accepted", "declined", "expired"],
    terminal: ["accepted", "declined", "expired"],
    transitions: {
      draft: {
        send: "sent",
        decline: "declined",
        expire: "expired",
      },
      sent: {
        view: "viewed",
        accept: "accepted",
        decline: "declined",
        expire: "expired",
      },
      viewed: {
        view: "viewed",
        accept: "accepted",
        decline: "declined",
        expire: "expired",
      },
      accepted: {},
      declined: {},
      expired: {},
    },
  },

  contract: {
    label: "Contrato",
    initial: "rascunho",
    states: ["rascunho", "ativo", "encerrado", "cancelado"],
    terminal: ["encerrado", "cancelado"],
    transitions: {
      rascunho: {
        activate: "ativo",
        cancel: "cancelado",
      },
      ativo: {
        close: "encerrado",
        cancel: "cancelado",
      },
      encerrado: {},
      cancelado: {},
    },
  },

  exam: {
    label: "Exame",
    initial: "pedido",
    states: ["pedido", "chegou", "avaliado", "entregue"],
    terminal: ["entregue"],
    transitions: {
      pedido: {
        arrive: "chegou",
        evaluate: "avaliado",
      },
      chegou: {
        arrive: "chegou",
        evaluate: "avaliado",
      },
      avaliado: {
        arrive: "avaliado",
        evaluate: "avaliado",
        deliver: "entregue",
      },
      entregue: {},
    },
  },

  conversation: {
    label: "Conversa WhatsApp",
    initial: "open",
    states: ["open", "resolved"],
    terminal: [],
    transitions: {
      open: {
        resolve: "resolved",
      },
      resolved: {
        reopen: "open",
      },
    },
  },

  whatsapp_handoff: {
    label: "Atendimento WhatsApp",
    initial: "queue",
    states: ["queue", "ai", "human"],
    terminal: [],
    transitions: {
      queue: {
        assign_ai: "ai",
        assign_human: "human",
        handoff: "human",
        return_queue: "queue",
      },
      ai: {
        assign_ai: "ai",
        assign_human: "human",
        handoff: "human",
        return_queue: "queue",
      },
      human: {
        assign_ai: "ai",
        assign_human: "human",
        handoff: "human",
        return_queue: "queue",
      },
    },
  },

  session: {
    label: "Sessao clinica",
    initial: "active",
    states: ["active", "locked"],
    terminal: [],
    transitions: {
      active: {
        lock: "locked",
      },
      locked: {
        unlock: "active",
      },
    },
  },

  totp: {
    label: "Autenticacao em dois fatores (2FA)",
    initial: "disabled",
    states: ["disabled", "pending", "enabled"],
    terminal: [],
    transitions: {
      disabled: {
        setup: "pending",
      },
      pending: {
        setup: "pending",
        enable: "enabled",
      },
      enabled: {
        disable: "disabled",
      },
    },
  },

  recovery: {
    label: "Recuperacao CRM",
    initial: "contacted",
    states: ["contacted", "recovered", "dismissed"],
    terminal: ["recovered"],
    transitions: {
      contacted: {
        contact: "contacted",
        recover: "recovered",
        dismiss: "dismissed",
      },
      dismissed: {
        contact: "contacted",
        recover: "recovered",
      },
      recovered: {},
    },
  },

  clinical_note: {
    label: "Registro clinico",
    initial: "draft",
    states: ["draft", "finalized"],
    terminal: ["finalized"],
    transitions: {
      draft: {
        save_draft: "draft",
        finalize: "finalized",
      },
      finalized: {},
    },
  },

  problem: {
    label: "Problema do paciente",
    initial: "pendente",
    states: ["pendente", "resolvido"],
    terminal: [],
    transitions: {
      pendente: {
        note: "pendente",
        resolve: "resolvido",
      },
      resolvido: {
        note: "resolvido",
        reopen: "pendente",
      },
    },
  },
};

const STATE_LABELS = {
  appointment: {
    scheduled: "agendado",
    confirmed: "confirmado",
    waiting: "aguardando",
    called: "chamado",
    in_progress: "em atendimento",
    completed: "concluido",
    no_show: "falta/nao aguardou",
    cancelled: "cancelado",
    blocked: "bloqueio",
  },
  deposit: {
    none: "sem sinal",
    waived: "dispensado",
    pending: "pendente",
    reported: "informado pelo paciente",
    paid: "pago",
    cancelled: "cancelado",
  },
  transaction: {
    pending: "pendente",
    paid: "pago",
    cancelled: "cancelado",
  },
  proposal: {
    draft: "rascunho",
    sent: "enviada",
    viewed: "visualizada",
    accepted: "aceita",
    declined: "recusada",
    expired: "expirada",
  },
  contract: {
    rascunho: "rascunho",
    ativo: "ativo",
    encerrado: "encerrado",
    cancelado: "cancelado",
  },
  exam: {
    pedido: "pedido",
    chegou: "chegou",
    avaliado: "avaliado",
    entregue: "entregue",
  },
  conversation: {
    open: "aberta",
    resolved: "finalizada",
  },
  whatsapp_handoff: {
    queue: "fila",
    ai: "IA",
    human: "equipe",
  },
  session: {
    active: "ativa",
    locked: "bloqueada",
  },
  totp: {
    disabled: "desativado",
    pending: "aguardando confirmacao",
    enabled: "ativo",
  },
  recovery: {
    contacted: "contatado",
    recovered: "recuperado",
    dismissed: "dispensado",
  },
  clinical_note: {
    draft: "rascunho",
    finalized: "finalizado",
  },
  problem: {
    pendente: "pendente",
    resolvido: "resolvido",
  },
};

const EVENT_LABELS = {
  confirm: "confirmar",
  reschedule: "reagendar",
  checkin: "registrar chegada",
  call: "chamar na TV",
  start: "iniciar atendimento",
  complete: "concluir atendimento",
  no_show: "marcar falta",
  cancel: "cancelar",
  public_cancel: "cancelar pelo link",
  declare_pix: "informar Pix",
  pay: "registrar pagamento",
  send: "enviar",
  view: "marcar visualizacao",
  accept: "aceitar",
  decline: "recusar",
  expire: "expirar",
  activate: "ativar",
  close: "encerrar",
  arrive: "registrar chegada",
  evaluate: "avaliar",
  deliver: "entregar",
  resolve: "finalizar",
  reopen: "reabrir",
  assign_ai: "atribuir a IA",
  assign_human: "atribuir a equipe",
  handoff: "passar para equipe",
  return_queue: "devolver para fila",
  lock: "bloquear sessao",
  unlock: "desbloquear sessao",
  setup: "iniciar configuracao 2FA",
  enable: "ativar 2FA",
  disable: "desativar 2FA",
  contact: "registrar contato",
  recover: "marcar recuperado",
  dismiss: "dispensar",
  save_draft: "salvar rascunho",
  finalize: "finalizar registro",
  note: "registrar anotacao",
};

/**
 * Executa uma transicao na maquina de estados indicada.
 * Retorna o proximo estado ou lanca TransitionError (HTTP 409).
 */
export function transition(machine, from, event, { message = null, code = "INVALID_TRANSITION" } = {}) {
  const def = MACHINES[machine];
  if (!def) {
    throw new TransitionError(`Maquina de estados desconhecida: ${String(machine)}.`, {
      machine,
      from,
      event,
      code: "UNKNOWN_MACHINE",
    });
  }
  const fromKey = from == null ? "" : String(from);
  const eventKey = event == null ? "" : String(event);
  const table = Object.prototype.hasOwnProperty.call(def.transitions, fromKey)
    ? def.transitions[fromKey]
    : null;
  const next = table && Object.prototype.hasOwnProperty.call(table, eventKey) ? table[eventKey] : null;
  if (!next) {
    const fromLabel = STATE_LABELS[machine]?.[fromKey] || fromKey || "desconhecido";
    const eventLabel = EVENT_LABELS[eventKey] || eventKey || "acao invalida";
    const msg =
      message ||
      `${def.label}: nao e possivel ${eventLabel} quando a situacao atual e "${fromLabel}".`;
    throw new TransitionError(msg, { machine, from: fromKey, event: eventKey, code });
  }
  return next;
}

export function canTransition(machine, from, event) {
  const def = MACHINES[machine];
  if (!def) return false;
  const table = Object.prototype.hasOwnProperty.call(def.transitions, from)
    ? def.transitions[from]
    : null;
  return Boolean(table && Object.prototype.hasOwnProperty.call(table, event));
}

export function appointmentStatusToEvent(targetStatus) {
  const map = {
    confirmed: "confirm",
    waiting: "checkin",
    called: "call",
    in_progress: "start",
    completed: "complete",
    no_show: "no_show",
    cancelled: "cancel",
  };
  return Object.prototype.hasOwnProperty.call(map, targetStatus) ? map[targetStatus] : `__to_${targetStatus}`;
}

export function proposalStatusToEvent(targetStatus) {
  const map = {
    sent: "send",
    viewed: "view",
    accepted: "accept",
    declined: "decline",
    expired: "expire",
  };
  return Object.prototype.hasOwnProperty.call(map, targetStatus) ? map[targetStatus] : `__to_${targetStatus}`;
}

export function contractStatusToEvent(targetStatus) {
  const map = {
    ativo: "activate",
    encerrado: "close",
    cancelado: "cancel",
  };
  return Object.prototype.hasOwnProperty.call(map, targetStatus) ? map[targetStatus] : `__to_${targetStatus}`;
}

export function transactionStatusToEvent(targetStatus) {
  const map = {
    paid: "pay",
    cancelled: "cancel",
  };
  return Object.prototype.hasOwnProperty.call(map, targetStatus) ? map[targetStatus] : `__to_${targetStatus}`;
}

export function recoveryStatusToEvent(targetStatus) {
  const map = {
    contacted: "contact",
    recovered: "recover",
    dismissed: "dismiss",
  };
  return Object.prototype.hasOwnProperty.call(map, targetStatus) ? map[targetStatus] : `__to_${targetStatus}`;
}

export function getSessionState(sessionRow) {
  return sessionRow?.locked_at || sessionRow?.locked ? "locked" : "active";
}

export function getTotpState(userRow) {
  if (userRow?.totp_enabled) return "enabled";
  if (userRow?.totp_secret_enc) return "pending";
  return "disabled";
}

export function getWhatsappHandoffState(contactRow) {
  if (!contactRow) return "queue";
  if (contactRow.assigned_user_id || contactRow.needs_human) return "human";
  if (contactRow.assigned_agent_id) return "ai";
  return "queue";
}

/**
 * Executa operacoes de leitura + verificacao + escrita em transacao SQLite IMMEDIATE
 * (sem await no interior, evitando intercalacao entre handlers assincronos).
 */
export function withImmediateTx(db, fn) {
  if (db.isTransaction) return fn();
  db.exec("BEGIN IMMEDIATE");
  try {
    const out = fn();
    db.exec("COMMIT");
    return out;
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // ignora erro de rollback se a transacao ja foi fechada
    }
    throw err;
  }
}
