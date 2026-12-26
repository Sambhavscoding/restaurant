"use client";

import {
  useEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type ReactNode,
  type TouchEvent,
} from "react";
import {
  AnimatePresence,
  motion,
  useReducedMotion,
  type PanInfo,
} from "motion/react";

export const SPRING_SNAPPY = {
  type: "spring" as const,
  stiffness: 420,
  damping: 32,
  mass: 0.7,
};

export const SPRING_SHEET = {
  type: "spring" as const,
  stiffness: 340,
  damping: 34,
  mass: 0.85,
};

export const STAFF_FAST_TRANSITION = {
  duration: 0.11,
  ease: "easeOut" as const,
};

/**
 * Safely trigger a brief haptic tap on devices that support the Vibration API.
 * Meaning must never depend on vibration alone.
 */
export function triggerHaptic(pattern: number | number[] = 18): void {
  if (typeof window === "undefined") return;
  try {
    if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
      navigator.vibrate(pattern);
    }
  } catch {
    // Ignore vibration errors (e.g. blocked by browser policy)
  }
}

/**
 * Principle 3: Blur crossfade for icon swaps (opacity + 0 -> 4px -> 0 blur, ~200ms).
 * Respects prefers-reduced-motion with an instant/short fade.
 */
export function IconMorph({
  iconKey,
  children,
}: {
  iconKey: string;
  children: ReactNode;
}) {
  const prefersReduced = useReducedMotion();

  if (prefersReduced) {
    return (
      <span style={{ display: "inline-flex", alignItems: "center", justifyContent: "center" }}>
        {children}
      </span>
    );
  }

  return (
    <span
      style={{
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        position: "relative",
        minWidth: "16px",
        minHeight: "16px",
      }}
    >
      <AnimatePresence mode="wait" initial={false}>
        <motion.span
          key={iconKey}
          initial={{ opacity: 0, filter: "blur(4px)", scale: 0.88 }}
          animate={{ opacity: 1, filter: "blur(0px)", scale: 1 }}
          exit={{ opacity: 0, filter: "blur(4px)", scale: 0.88 }}
          transition={{ duration: 0.19, ease: [0.22, 1, 0.36, 1] }}
          style={{ display: "inline-flex", alignItems: "center", justifyContent: "center" }}
        >
          {children}
        </motion.span>
      </AnimatePresence>
    </span>
  );
}

/**
 * Principle 5: Mask reveal using clip-path ONLY for real entrances:
 * first menu load, order confirmation, loyalty stamp earned.
 * Falls back to a short opacity fade under prefers-reduced-motion.
 */
export function MaskReveal({
  children,
  direction = "up",
  delay = 0,
  className,
  style,
}: {
  children: ReactNode;
  direction?: "up" | "radial";
  delay?: number;
  className?: string;
  style?: React.CSSProperties;
}) {
  const prefersReduced = useReducedMotion();

  if (prefersReduced) {
    return (
      <motion.div
        className={className}
        style={style}
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.14, delay }}
      >
        {children}
      </motion.div>
    );
  }

  const initialClip =
    direction === "radial"
      ? "circle(0% at 50% 50%)"
      : "inset(0% 0% 100% 0% round 10px)";
  const animateClip =
    direction === "radial"
      ? "circle(100% at 50% 50%)"
      : "inset(0% 0% 0% 0% round 10px)";

  return (
    <motion.div
      className={className}
      style={style}
      initial={{ opacity: 0.01, clipPath: initialClip }}
      animate={{ opacity: 1, clipPath: animateClip }}
      transition={{ duration: 0.34, delay, ease: [0.22, 1, 0.36, 1] }}
    >
      {children}
    </motion.div>
  );
}

/**
 * Principle 1: Success you can feel (scale 1 -> 1.06 -> 1 pulse + optional haptic)
 * Principle 10: Immediate pressed scale feedback on tap.
 */
export function PulseButton({
  confirmed = false,
  className = "",
  children,
  type = "button",
  disabled,
  onClick,
  style,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  confirmed?: boolean;
}) {
  const prefersReduced = useReducedMotion();
  const prevConfirmed = useRef(false);

  useEffect(() => {
    if (confirmed && !prevConfirmed.current) {
      triggerHaptic(18);
    }
    prevConfirmed.current = confirmed;
  }, [confirmed]);

  return (
    <motion.button
      type={type}
      disabled={disabled}
      onClick={onClick}
      className={className}
      style={style}
      whileTap={prefersReduced || disabled ? undefined : { scale: 0.97 }}
      animate={
        !prefersReduced && confirmed
          ? { scale: [1, 1.06, 1] }
          : { scale: 1 }
      }
      transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }}
      {...(rest as Record<string, unknown>)}
    >
      {children}
    </motion.button>
  );
}

/**
 * Principle 4: Rubber band at edges for horizontal category strips / carousels.
 * Resists drags past the left/right scroll limits and springs back.
 */
export function RubberScrollStrip({
  children,
  className = "",
  style,
  ariaLabel,
}: {
  children: ReactNode;
  className?: string;
  style?: React.CSSProperties;
  ariaLabel?: string;
}) {
  const prefersReduced = useReducedMotion();
  const ref = useRef<HTMLDivElement | null>(null);
  const startX = useRef<number | null>(null);
  const [stretch, setStretch] = useState(0);

  function handleTouchStart(e: TouchEvent<HTMLDivElement>) {
    if (prefersReduced || e.touches.length !== 1) return;
    startX.current = e.touches[0].clientX;
  }

  function handleTouchMove(e: TouchEvent<HTMLDivElement>) {
    const el = ref.current;
    if (prefersReduced || !el || startX.current === null || e.touches.length !== 1) return;
    const dx = e.touches[0].clientX - startX.current;
    const atStart = el.scrollLeft <= 1;
    const atEnd = el.scrollLeft + el.clientWidth >= el.scrollWidth - 1;
    if (atStart && dx > 0) {
      setStretch(Math.min(28, dx * 0.22));
    } else if (atEnd && dx < 0) {
      setStretch(Math.max(-28, dx * 0.22));
    } else if (stretch !== 0) {
      setStretch(0);
    }
  }

  function handleTouchEnd() {
    startX.current = null;
    if (stretch !== 0) setStretch(0);
  }

  return (
    <div
      ref={ref}
      className={`rubber-scroll-strip ${className}`}
      aria-label={ariaLabel}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      onTouchCancel={handleTouchEnd}
      style={{
        display: "flex",
        gap: "8px",
        overflowX: "auto",
        paddingBottom: "2px",
        WebkitOverflowScrolling: "touch",
        overscrollBehaviorX: "contain",
        scrollbarWidth: "none",
        ...style,
      }}
    >
      <motion.div
        animate={{ x: prefersReduced ? 0 : stretch }}
        transition={
          stretch === 0
            ? { type: "spring", stiffness: 360, damping: 28 }
            : { duration: 0.04 }
        }
        style={{ display: "flex", gap: "8px", alignItems: "center" }}
      >
        {children}
      </motion.div>
    </div>
  );
}

/**
 * Principle 2 (Grow same element via layoutId)
 * Principle 4 (Rubber band drag resistance at top/bottom limits)
 * Principle 6 (One focus at a time: dim & scroll-lock background)
 */
export function BottomSheet({
  open,
  onClose,
  title,
  layoutId,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  layoutId?: string;
  children: ReactNode;
}) {
  const prefersReduced = useReducedMotion();

  useEffect(() => {
    if (!open) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    function handleKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    window.addEventListener("keydown", handleKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", handleKey);
    };
  }, [open, onClose]);

  function handleDragEnd(_: MouseEvent | globalThis.TouchEvent | PointerEvent, info: PanInfo) {
    if (info.offset.y > 100 || info.velocity.y > 500) {
      onClose();
    }
  }

  return (
    <AnimatePresence>
      {open && (
        <div
          className="sheet-portal"
          role="dialog"
          aria-modal="true"
          aria-label={title}
        >
          <motion.div
            className="sheet-backdrop"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: prefersReduced ? 0.1 : 0.2 }}
            onClick={onClose}
          />
          <motion.div
            className="sheet-panel"
            initial={prefersReduced ? { opacity: 0 } : { y: "100%", opacity: 0.94 }}
            animate={prefersReduced ? { opacity: 1 } : { y: 0, opacity: 1 }}
            exit={prefersReduced ? { opacity: 0 } : { y: "100%", opacity: 0.94 }}
            transition={prefersReduced ? { duration: 0.12 } : SPRING_SHEET}
            drag={prefersReduced ? false : "y"}
            dragConstraints={{ top: 0, bottom: 0 }}
            dragElastic={{ top: 0.1, bottom: 0.6 }}
            onDragEnd={handleDragEnd}
          >
            <div className="sheet-handle-wrap" aria-hidden="true">
              <div className="sheet-handle" />
            </div>
            <div className="sheet-header">
              <h2>{title}</h2>
              <button
                type="button"
                className="btn btn-sm"
                onClick={onClose}
                aria-label={`Close ${title}`}
                style={{ minHeight: "44px", minWidth: "44px" }}
              >
                Close
              </button>
            </div>
            <div className="sheet-body">{children}</div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}
