// One-off icon generator (needs `sharp`). The generated PNGs are committed in app/icons.
import sharp from "sharp";
import { mkdir } from "node:fs/promises";

const svg = (pad, radius) => `
<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
  <rect width="512" height="512" rx="${radius}" fill="#4f46e5"/>
  <g transform="translate(256 256) scale(${1 - pad}) translate(-256 -256)">
    <circle cx="256" cy="256" r="150" fill="none" stroke="#fff" stroke-width="28"/>
    <path d="M190 262 l46 46 l90 -100" fill="none" stroke="#fff" stroke-width="30" stroke-linecap="round" stroke-linejoin="round"/>
  </g>
</svg>`;

await mkdir("app/icons", { recursive: true });
const make = (name, size, pad, radius) =>
  sharp(Buffer.from(svg(pad, radius))).resize(size, size).png().toFile(`app/icons/${name}`);
await make("icon-192.png", 192, 0, 96);
await make("icon-512.png", 512, 0, 96);
await make("icon-maskable-512.png", 512, 0.18, 0); // full-bleed with safe-zone padding
console.log("icons written");
