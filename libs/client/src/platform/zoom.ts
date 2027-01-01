export const zoomSteps = [80, 90, 100, 110, 125, 150, 175, 200];
export type ZoomAction = "zoomIn" | "zoomOut" | "zoomReset";
export function stepZoom(percent: number, action: ZoomAction) {
  if (action === "zoomReset") return 100;
  return action === "zoomIn"
    ? (zoomSteps.find((step) => step > percent) ?? 200)
    : (zoomSteps.findLast((step) => step < percent) ?? 80);
}
