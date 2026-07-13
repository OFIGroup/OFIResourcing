// Measure rendered text width (px) so the timeline can pack lanes by label width,
// not just by date overlap — preventing a long label from running over the next bar.
let ctx: CanvasRenderingContext2D | null | undefined;
export function textWidth(text: string, font: string): number {
  if (ctx === undefined) ctx = document.createElement('canvas').getContext('2d');
  if (!ctx) return text.length * 6; // fallback estimate
  ctx.font = font;
  return ctx.measureText(text).width;
}
