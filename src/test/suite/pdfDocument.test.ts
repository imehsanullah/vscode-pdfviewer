import * as assert from 'assert';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { PdfDocument, PdfDocumentView } from '../../pdfDocument';

class TestView implements PdfDocumentView {
  public readonly isReady = true;
  public dataToSave = Uint8Array.from([4, 5, 6]);
  public loadedData: Uint8Array | undefined;
  public wasMarkedSaved = false;

  public loadDocument(data: Uint8Array): Thenable<boolean> {
    this.loadedData = data;
    return Promise.resolve(true);
  }

  public requestDocumentData(): Promise<Uint8Array> {
    return Promise.resolve(this.dataToSave);
  }

  public markSaved(): Thenable<boolean> {
    this.wasMarkedSaved = true;
    return Promise.resolve(true);
  }
}

export async function testPdfDocumentLifecycle(): Promise<void> {
  const directory = vscode.Uri.file(
    path.join(os.tmpdir(), `vscode-pdf-${Date.now()}-${process.pid}`),
  );
  const source = vscode.Uri.joinPath(directory, 'source.pdf');
  const backup = vscode.Uri.joinPath(directory, 'backup.pdf');
  await vscode.workspace.fs.createDirectory(directory);
  await vscode.workspace.fs.writeFile(source, Uint8Array.from([1, 2, 3]));

  let editEvents = 0;
  const document = await PdfDocument.create(source, undefined, () => {
    editEvents++;
  });
  const view = new TestView();
  const registration = document.addView(view);
  const cancellation = new vscode.CancellationTokenSource();

  try {
    document.markEdited();
    document.markEdited();
    assert.strictEqual(editEvents, 1);
    await document.save(source, cancellation.token);
    assert.deepStrictEqual(
      Array.from(await vscode.workspace.fs.readFile(source)),
      [4, 5, 6],
    );
    assert.ok(view.wasMarkedSaved);

    await vscode.workspace.fs.writeFile(source, Uint8Array.from([7, 8, 9]));
    await document.revert(cancellation.token);
    assert.deepStrictEqual(Array.from(view.loadedData || []), [7, 8, 9]);

    view.dataToSave = Uint8Array.from([10, 11, 12]);
    document.markEdited();
    const documentBackup = await document.backup(backup, cancellation.token);
    assert.deepStrictEqual(
      Array.from(await vscode.workspace.fs.readFile(backup)),
      [10, 11, 12],
    );
    await documentBackup.delete();
    await assert.rejects(Promise.resolve(vscode.workspace.fs.stat(backup)));
  } finally {
    cancellation.dispose();
    registration.dispose();
    document.dispose();
    await vscode.workspace.fs.delete(directory, {
      recursive: true,
      useTrash: false,
    });
  }
}
