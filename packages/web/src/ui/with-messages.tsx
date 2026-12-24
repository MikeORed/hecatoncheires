import { I18nProvider } from '@cloudscape-design/components/i18n';
import enMessages from '@cloudscape-design/components/i18n/messages/all.en';
import type { ReactNode } from 'react';

/**
 * Cloudscape's English strings. Without them the components render blank labels: the
 * DateRangePicker's ranges, headings and buttons, and several aria labels (D81).
 */
export function WithMessages({ children }: { children: ReactNode }) {
  return (
    <I18nProvider locale="en" messages={[enMessages]}>
      {children}
    </I18nProvider>
  );
}
