import { useEffect, useState } from "react";

export type AdminSection =
  | "dashboard"
  | "agenda"
  | "crm"
  | "radar"
  | "financeiro"
  | "site"
  | "pacientes"
  | "conversas"
  | "configuracoes"
  | "ia"
  | "atendimentos"
  | "servicos"
  | "relatorios"
  | "contratos"
  | "perfil";

export type AppRoute =
  | { kind: "landing"; slug: string | null }
  | { kind: "confirm"; token: string }
  | { kind: "triage"; token: string }
  | { kind: "proposal"; token: string }
  | { kind: "tv"; slug: string }
  | { kind: "admin"; section: AdminSection; id?: string };

const ADMIN_SECTIONS: Record<string, AdminSection> = {
  "": "dashboard",
  dashboard: "dashboard",
  "raio-x": "dashboard",
  agenda: "agenda",
  crm: "crm",
  radar: "radar",
  recuperacao: "radar",
  financeiro: "financeiro",
  pix: "financeiro",
  site: "site",
  estudio: "site",
  pacientes: "pacientes",
  clientes: "pacientes",
  conversas: "conversas",
  whatsapp: "conversas",
  inbox: "conversas",
  conexoes: "configuracoes",
  configuracoes: "configuracoes",
  config: "configuracoes",
  ajustes: "configuracoes",
  webhooks: "configuracoes",
  integracoes: "configuracoes",
  ia: "ia",
  "ia-da-clinica": "ia",
  agentes: "ia",
  atendimentos: "atendimentos",
  fila: "atendimentos",
  atendimento: "atendimentos",
  servicos: "servicos",
  procedimentos: "servicos",
  relatorios: "relatorios",
  relatorio: "relatorios",
  contratos: "contratos",
  contrato: "contratos",
  convenios: "contratos",
  perfil: "perfil",
  "meu-perfil": "perfil",
};

export function parseRoute(pathname: string): AppRoute {
  const clean = (pathname || "/").replace(/\/+$/, "") || "/";
  const parts = clean.split("/").filter(Boolean);

  if (parts.length === 0) {
    return { kind: "landing", slug: null };
  }

  const [first, second] = parts;

  if (first === "c" && second) {
    return { kind: "landing", slug: decodeURIComponent(second) };
  }
  if (first === "confirmar" && second) {
    return { kind: "confirm", token: decodeURIComponent(second) };
  }
  if (first === "triagem" && second) {
    return { kind: "triage", token: decodeURIComponent(second) };
  }
  if (first === "p" && second) {
    return { kind: "proposal", token: decodeURIComponent(second) };
  }
  if (first === "tv" && second) {
    return { kind: "tv", slug: decodeURIComponent(second) };
  }
  if (first === "admin") {
    const mapped = ADMIN_SECTIONS[(second || "").toLowerCase()] || "dashboard";
    const third = parts[2] ? decodeURIComponent(parts[2]) : undefined;
    return third ? { kind: "admin", section: mapped, id: third } : { kind: "admin", section: mapped };
  }

  return { kind: "landing", slug: null };
}

export function adminPathFor(section: AdminSection): string {
  return section === "dashboard" ? "/admin" : `/admin/${section}`;
}

export function navigate(to: string, opts?: { replace?: boolean }): void {
  if (typeof window === "undefined") return;
  const target = to.startsWith("/") ? to : `/${to}`;
  if (window.location.pathname + window.location.search === target) return;

  if (opts?.replace) {
    window.history.replaceState({}, "", target);
  } else {
    window.history.pushState({}, "", target);
  }
  window.dispatchEvent(new CustomEvent("pulso:navigate"));
  window.scrollTo({ top: 0, behavior: "instant" as ScrollBehavior });
}

export function useRoute(): { pathname: string; route: AppRoute } {
  const [pathname, setPathname] = useState<string>(() =>
    typeof window === "undefined" ? "/" : window.location.pathname,
  );

  useEffect(() => {
    const sync = () => setPathname(window.location.pathname);
    window.addEventListener("popstate", sync);
    window.addEventListener("pulso:navigate", sync);
    return () => {
      window.removeEventListener("popstate", sync);
      window.removeEventListener("pulso:navigate", sync);
    };
  }, []);

  return { pathname, route: parseRoute(pathname) };
}