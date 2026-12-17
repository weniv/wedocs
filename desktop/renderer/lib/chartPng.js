// 차트 정의 → PNG 바이트. SVG(common/chart.js)를 화면 캔버스에 그려 뽑는다.
// 사람의 '그래프' 창과 AI의 insert_chart가 같은 길로 그림을 만든다. 2배 크기로 그려 확대·인쇄에도 또렷하다.
import { chartSvg } from "../../common/chart.js";

export const chartPng = async (spec, scale = 2) => {
  const { svg, width, height } = chartSvg(spec);
  const image = new Image();
  await new Promise((resolve, reject) => {
    image.onload = resolve;
    image.onerror = () => reject(new Error("차트 그림을 만들지 못했어요."));
    image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  });
  const canvas = document.createElement("canvas");
  canvas.width = width * scale;
  canvas.height = height * scale;
  const context = canvas.getContext("2d");
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("차트 그림을 만들지 못했어요.");
  return new Uint8Array(await blob.arrayBuffer());
};
