import { t } from '../i18n';
import type { MatPaper } from '../mat';
import { matPdf } from '../mat-pdf';

/**
 * Saves the printable scan mat (`mat-pdf.ts`) in the user's language. Made on the device: no
 * download from anywhere, so it also works offline. Thin.
 */
export function downloadMat(paper: MatPaper) {
  const pdf = matPdf(paper, {
    title: t('mat.sheet.title'),
    lines: [t('mat.sheet.print'), t('mat.sheet.place'), t('mat.sheet.flat')],
    bar: t('mat.sheet.bar'),
  });
  const url = URL.createObjectURL(new Blob([pdf as Uint8Array<ArrayBuffer>], { type: 'application/pdf' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `room-scanner-mat-${paper}.pdf`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
