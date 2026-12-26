import { editor } from "monaco-editor/editor/editor.api";

export function hasDraft(marker: string) {
  return editor.getModels().some(model => model.getValue().includes(marker));
}

// Observer only: all actual typing, formatting, Undo and Redo go through the form.
export function fieldValue(element: Element) {
  const field = editor.getEditors().find(candidate => element.contains(candidate.getDomNode()));
  const model = field?.getModel();
  if (!model) throw new Error("Expected the live Monaco model inside this field");
  return model.getValue().replaceAll("\r\n", "\n");
}
