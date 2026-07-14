import { testPdfCustomEditorOpens } from './extension.test';
import { testPdfDocumentLifecycle } from './pdfDocument.test';

export async function run(): Promise<void> {
  await testPdfDocumentLifecycle();
  console.log('  ✓ saves, reverts, and backs up edited PDF data');

  await testPdfCustomEditorOpens();
  console.log('  ✓ opens a PDF with the contributed custom editor');
}
