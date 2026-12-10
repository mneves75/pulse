import React from "react";
import { CLINIC_ICON_PATHS, type ClinicIconName } from "../lib/clinic-icons";

export type ClinicTone = "azul" | "menta" | "ambar" | "lilas" | "agua" | "grafite" | "rosa";

export const ClinicIcon: React.FC<{ name: ClinicIconName; tone?: ClinicTone; size?: number; bare?: boolean; className?: string }> = ({
  name,
  tone = "azul",
  size = 16,
  className = "",
}) => (
  <span className={`ci-bare t-${tone} ${className}`} aria-hidden="true">
    <svg viewBox="0 0 256 256" width={size} height={size} fill="currentColor" aria-hidden="true" dangerouslySetInnerHTML={{ __html: CLINIC_ICON_PATHS[name] }} />
  </span>
);

export const ClinicStat: React.FC<{
  icon: ClinicIconName;
  tone?: ClinicTone;
  label: React.ReactNode;
  value: React.ReactNode;
  total?: React.ReactNode;
  sub?: React.ReactNode;
  ring?: number;
  ringLabel?: React.ReactNode;
  bar?: number;
  barLabel?: React.ReactNode;
  badge?: React.ReactNode;
  hero?: boolean;
  active?: boolean;
  onClick?: () => void;
  className?: string;
  title?: string;
}> = ({ icon, tone = "azul", label, value, total, sub, bar, barLabel, badge, hero, active, onClick, className = "", title }) => {
  const Tag = onClick ? "button" : "div";
  return (
    <Tag
      {...(onClick ? { type: "button" as const, onClick, "aria-pressed": active } : {})}
      className={`cstat t-${tone}${hero || active ? " is-hero" : ""}${active ? " is-active" : ""}${onClick ? " is-click" : ""} ${className}`}
      title={title}
    >
      <span className="cstat-top">
        <span className="cstat-label">{label}</span>
        {badge ? <span className="cstat-badge">{badge}</span> : <ClinicIcon name={icon} tone={tone} size={15} />}
      </span>
      <span className="cstat-value">
        <strong>{value}</strong>
        {total !== undefined && <span className="cstat-total">/{total}</span>}
      </span>
      {sub && <span className="cstat-sub">{sub}</span>}
      {bar !== undefined && (
        <span className="cstat-barwrap">
          <span className="cstat-bar" aria-hidden="true">
            <span style={{ width: `${Math.round(Math.max(0, Math.min(1, bar)) * 100)}%` }} />
          </span>
          {barLabel && <em className="cstat-barlbl">{barLabel}</em>}
        </span>
      )}
    </Tag>
  );
};
