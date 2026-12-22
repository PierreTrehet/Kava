import { createElement, type ComponentProps } from 'react';

// In recent WebView2 versions the built-in button lets a long selection
// ellipsize without hiding the chevron. Older engines keep a native select.
// The browser owns the selectedcontent mirror, focus and keyboard behavior.
const customizable =
  typeof window !== 'undefined' &&
  'HTMLSelectedContentElement' in window &&
  CSS.supports('appearance: base-select');

export function Select({ children, ...props }: ComponentProps<'select'>) {
  return (
    <select {...props}>
      {customizable && !props.multiple && (
        <button type="button">{createElement('selectedcontent')}</button>
      )}
      {children}
    </select>
  );
}
