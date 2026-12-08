import { X } from "lucide-react";
import { useId } from "react";
import type { JSX, ReactNode } from "react";

export interface LitsMascotProps {
  message: ReactNode;
  tone?: "happy" | "alert";
  actionLabel?: string;
  onAction?: () => void;
  onDismiss?: () => void;
  dismissLabel?: string;
}

/**
 * Small companion that explains what is going on. It is decorative for screen
 * readers (aria-hidden) because the bubble text carries the actual message.
 */
export function LitsMascot({
  message,
  tone = "happy",
  actionLabel,
  onAction,
  onDismiss,
  dismissLabel = "Tanca",
}: LitsMascotProps): JSX.Element {
  // Colons are legal in useId() but awkward inside url(#…), so strip them.
  const gradientId = `mascot-body-${useId().replace(/:/g, "")}`;

  return (
    <div className={`mascot mascot--${tone}`}>
      <svg className="mascot-art" viewBox="0 0 96 96" aria-hidden="true">
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#a8ffdb" />
            <stop offset="100%" stopColor="#4fd79b" />
          </linearGradient>
        </defs>
        <ellipse className="mascot-shadow" cx="48" cy="88" rx="24" ry="5" />
        <line className="mascot-antenna" x1="48" y1="12" x2="48" y2="4" />
        <circle className="mascot-antenna-tip" cx="48" cy="4" r="3.6" />
        <path
          className="mascot-body"
          d="M48 10c19.5 0 33 12.6 33 31.5C81 61 67 74 48 74S15 61 15 41.5C15 22.6 28.5 10 48 10Z"
          fill={`url(#${gradientId})`}
        />
        <g className="mascot-eyes">
          <ellipse cx="37" cy="42" rx="4.6" ry="6" />
          <ellipse cx="59" cy="42" rx="4.6" ry="6" />
        </g>
        <path className="mascot-mouth" d="M40 55c4.5 4.5 11.5 4.5 16 0" />
        <circle className="mascot-cheek" cx="27" cy="52" r="4" />
        <circle className="mascot-cheek" cx="69" cy="52" r="4" />
      </svg>

      <div className="mascot-bubble">
        <p className="mascot-text">{message}</p>
        {(actionLabel || onDismiss) && (
          <div className="mascot-actions">
            {actionLabel && onAction && (
              <button type="button" className="mascot-action" onClick={onAction}>
                {actionLabel}
              </button>
            )}
            {onDismiss && (
              <button
                type="button"
                className="mascot-dismiss"
                onClick={onDismiss}
                title={dismissLabel}
                aria-label={dismissLabel}
              >
                <X size={12} />
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
