import React from "react";

interface PulsoLogoProps {
  size?: number;
}

/**
 * Pulsinho: o mascote do Pulso (coração felpudo feito com o Open Bot Avatar, MIT).
 * `size` é o tamanho do antigo ícone; o mascote sai um pouco maior para ler bem.
 */
export const PulsoLogo: React.FC<PulsoLogoProps> = ({ size = 22 }) => {
  const px = Math.round(size * 1.75);
  return <img className="pulso-mascote" src="/pulsinho.webp" width={px} height={px} alt="" aria-hidden="true" draggable={false} />;
};
