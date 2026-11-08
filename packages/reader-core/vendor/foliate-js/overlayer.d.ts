// Type surface for the vendored overlayer.js (highlights, #42).
type Draw = (rects: DOMRectList | DOMRect[], options?: Record<string, unknown>) => SVGElement;
export declare class Overlayer {
  static highlight: Draw;
  static underline: Draw;
  static outline: Draw;
}
