"use client";

import type { ComponentProps } from "react";
import { Dialog } from "./Dialog";

/** Same native modal, close guard and focus lifecycle as Dialog. */
export function Drawer({ className = "", ...props }: Omit<ComponentProps<typeof Dialog>, "lockScroll">) {
  return <Dialog {...props} lockScroll className={`tf-ui-drawer ${className}`} />;
}
