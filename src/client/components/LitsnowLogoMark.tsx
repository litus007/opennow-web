import type { JSX } from "react";
import litsnowLogoMarkUrl from "../assets/litsnow-mark.png";

export function LitsnowLogoMark({ className }: { className?: string }): JSX.Element {
  return (
    <img
      src={litsnowLogoMarkUrl}
      alt=""
      aria-hidden="true"
      className={className}
      draggable={false}
    />
  );
}
