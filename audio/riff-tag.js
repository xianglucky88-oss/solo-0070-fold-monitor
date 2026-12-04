export function tag(view, offset) {
  return String.fromCharCode(...Array.from({length: 4}, (_, i) => view.getUint8(offset + i)));
}
