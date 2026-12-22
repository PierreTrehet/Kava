import * as Dialog from '@radix-ui/react-dialog';
import { useState, type ComponentProps } from 'react';

// These dialogs are controlled from the rail, keyboard or queue. There is no
// Radix Trigger inside their Root for focus restoration after unmount.
export function PanelContent({
  onCloseAutoFocus,
  ...props
}: ComponentProps<typeof Dialog.Content>) {
  const [opener] = useState(() => document.activeElement);
  return (
    <Dialog.Content
      {...props}
      onCloseAutoFocus={(event) => {
        onCloseAutoFocus?.(event);
        if (event.defaultPrevented) return;
        event.preventDefault();
        if (
          !(opener instanceof HTMLElement) ||
          !opener.isConnected ||
          opener === document.body ||
          opener.closest('[inert],[hidden],[aria-hidden="true"]') ||
          !opener.getClientRects().length
        )
          return;
        // Do not steal focus from a new dialog, navigation or an explicit handoff.
        const focused = document.activeElement;
        if (focused && focused !== document.body && focused !== opener) return;
        const current = document.querySelector(
          '[role="dialog"][data-state="open"]'
        );
        if (!current || current.contains(opener))
          opener.focus({ preventScroll: true });
      }}
    />
  );
}
