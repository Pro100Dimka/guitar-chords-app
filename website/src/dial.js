import instrument from "./tuner-assets/instrument.js";
const { strings, wave } = instrument;
const arc = new Path2D("M194.73 476.19 A454 454 0 0 1 1053.27 476.19");
const reflection = new Path2D("M956.54 883.81 A422 422 0 0 1 291.46 883.81");
export const clamp = (n, min, max) => Math.max(min, Math.min(max, n));
function signal(cents) {
  const d = Math.abs(cents);
  if (d <= 5) return "#78FC00";
  const [from, to, f] =
    d <= 25
      ? [[120, 252, 0], [255, 207, 66], (d - 5) / 20]
      : [[255, 207, 66], [255, 59, 53], Math.min(1, (d - 25) / 25)];
  return (
    "rgb(" + from.map((a, i) => Math.round(a + (to[i] - a) * f)).join(",") + ")"
  );
}
// Same 1248-unit instrument face and 952-unit aperture as CurrentNote in Skia.
export function dial(c, h, reading, progress, rotation, levels) {
  const chromatic = !!levels;
  const color = reading
    ? signal(reading.cents)
    : chromatic
      ? "#CCB38B"
      : "#778080";
  const radius = Math.min(h.width, h.height) / 2;
  const scale = radius / 476;
  const line = (x, y, X, Y, width, paint) => {
    c.beginPath();
    c.moveTo(x, y);
    c.lineTo(X, Y);
    c.lineWidth = width;
    c.strokeStyle = paint;
    c.stroke();
  };
  const circle = (x, y, r, paint, width = 0) => {
    c.beginPath();
    c.arc(x, y, r, 0, 2 * Math.PI);
    if (width) {
      c.strokeStyle = paint;
      c.lineWidth = width;
      c.stroke();
    } else {
      c.fillStyle = paint;
      c.fill();
    }
  };
  c.save();
  c.translate(h.x + h.width / 2, h.y + h.height / 2);
  if (chromatic) {
    circle(0, 0, radius + 13, "#0B1012");
    circle(0, 0, radius + 10, "#73644b", 1);
    const rim = c.createLinearGradient(-radius, -radius, radius, radius);
    ["#15120D", "#EED59A", "#8F7444", "#1D1810", "#D5B466", "#8F7444"].forEach(
      (v, i) => rim.addColorStop([0, 0.17, 0.3, 0.58, 0.8, 1][i], v),
    );
    circle(0, 0, radius + 5, rim, 2);
    circle(0, 0, radius + 1, "#fff9de", 0.8);
  }
  c.beginPath();
  c.ellipse(0, 0, h.width / 2, h.height / 2, 0, 0, Math.PI * 2);
  c.clip();
  c.fillStyle = "#020303";
  c.fill();
  c.scale(scale, scale);
  c.translate(-624, -624);
  const face = c.createRadialGradient(612, 520, 0, 612, 520, 660);
  face.addColorStop(0, "#000303");
  face.addColorStop(0.65, "#020505");
  face.addColorStop(1, "#151919");
  circle(624, 624, 476, face);
  c.save();
  c.translate(439, 330);
  c.rotate(-Math.PI / 10);
  const shine = c.createLinearGradient(-339, -260, 261, 260);
  shine.addColorStop(0, "#cadede29");
  shine.addColorStop(0.5, "#cadede0a");
  shine.addColorStop(1, "transparent");
  c.fillStyle = shine;
  c.beginPath();
  c.ellipse(0, 0, 405, 260, 0, 0, Math.PI * 2);
  c.fill();
  c.restore();
  c.globalAlpha = 0.07;
  const glow = c.createRadialGradient(624, 941, 100, 624, 941, 400);
  glow.addColorStop(0, color);
  glow.addColorStop(1, "transparent");
  circle(624, 941, 400, glow);
  c.globalAlpha = 0.6;
  c.strokeStyle = color;
  c.lineWidth = 2.1;
  c.stroke(reflection);
  c.globalAlpha = 0.08;
  c.fillStyle = color;
  c.fillRect(148, 1100 - progress * 952, 952, progress * 952);
  c.globalAlpha = 1;
  c.lineWidth = chromatic ? 6 : 29;
  c.shadowColor = color;
  c.shadowBlur = reading ? 7 : 2;
  c.stroke(arc);
  c.shadowBlur = 0;
  for (let i = 0; i < 47; i++) {
    const a = ((-161 + (142 * i) / 46) * Math.PI) / 180,
      x = Math.cos(a),
      y = Math.sin(a),
      r = i % 5 ? 413 : 406;
    line(
      624 + 426 * x,
      624 + 426 * y,
      624 + r * x,
      624 + r * y,
      i % 5 ? 2.4 : 3,
      color,
    );
  }
  if (reading) {
    c.save();
    c.translate(624, 624);
    c.rotate((rotation * 71 * Math.PI) / 180);
    c.fillStyle = "white";
    c.shadowBlur = 5;
    c.shadowColor = color;
    c.fillRect(-9, -470, 17, 121);
    c.restore();
  }
  const family = chromatic ? "Manrope" : "TunerRoboto";
  const name = reading?.name || "·",
    oct = reading ? String(reading.octave) : "";
  c.fillStyle = "#fff";
  c.font = "234px " + family;
  const width = c.measureText(name).width;
  c.font = "112px " + family;
  const left = 624 - (width + c.measureText(oct).width) / 2;
  c.fillText(oct, left + width, 523);
  c.font = "234px " + family;
  c.fillText(name, left, 510);
  line(263, 628, 985, 628, 3.4, "#F0FBFB");
  for (let i = 0; i <= 8; i++)
    line(263 + (722 * i) / 8, 610, 263 + (722 * i) / 8, 648, 4.8, "#EFF9F8");
  if (reading) {
    const x = 624 + 361 * rotation;
    c.globalAlpha = 0.2;
    circle(x, 628, 72, color);
    c.globalAlpha = 1;
    circle(x, 628, 30, color, 5);
    circle(x, 628, 22, "white");
  }
  c.font = Math.max(59, 11 / scale) + "px " + family;
  c.textAlign = "center";
  c.fillStyle = "#f8fcfa";
  c.fillText(reading ? reading.pitch.toFixed(1) + " Hz" : "·", 624, 745);
  c.globalAlpha = 0.3;
  line(284, 855, 954, 855, 3, color);
  c.globalAlpha = 1;
  const volume = 0.1 + 0.9 * clamp((reading?.volume || 0) / 0.12, 0, 1);
  if (chromatic) {
    const bars = levels.length === 32;
    levels.forEach((v, i) => {
      const step = 654 / (levels.length - 1),
        x = 296.92 + i * step;
      if (bars) line(x, 900, x, 900 - v * 130, 5, color);
      else if (i)
        line(
          x - step,
          855 - levels[i - 1] * 84 * volume,
          x,
          855 - v * 84 * volume,
          3.2,
          color,
        );
    });
  } else
    wave.forEach((v, i) =>
      line(
        296.92 + i * 9.62,
        855 - v * volume,
        296.92 + i * 9.62,
        855 + v * volume,
        3.2,
        color,
      ),
    );
  c.restore();
}

// Render the cylinder, wound-string grooves and specular from string-vibration.tsx.
export function metal(c, frame, index, bend) {
  const x = frame.stringLeft + (frame.stringWidth * index) / 5,
    bottom = frame.stringBottom;
  const { thickness, baseColor } = strings[index];
  c.save();
  c.beginPath();
  for (let i = 0; i <= 32; i++) {
    const xx = x + bend * Math.sin((i * Math.PI) / 32);
    if (i) c.lineTo(xx, (i * bottom) / 32);
    else c.moveTo(xx, 0);
  }
  const gradient = c.createLinearGradient(
    x - thickness / 2,
    0,
    x + thickness / 2,
    0,
  );
  for (let i = 0; i <= 16; i++) {
    const a = i / 8 - 1,
      light = 0.78 + Math.sqrt(1 - a * a) * 0.28;
    const spec =
      Math.exp(-(((a + 0.24) / 0.3) ** 2)) * (index < 4 ? 0.16 : 0.22);
    gradient.addColorStop(
      i / 16,
      "rgb(" +
        baseColor
          .map((v, k) =>
            Math.round((light * v + spec * [0.98, 0.97, 0.93][k]) * 255),
          )
          .join(",") +
        ")",
    );
  }
  c.strokeStyle =
    Math.abs(bend) < 0.5
      ? gradient
      : "rgb(" + baseColor.map((v) => Math.round(v * 255)).join(",") + ")";
  c.lineWidth = thickness;
  c.stroke();
  if (index < 4) {
    c.strokeStyle = "rgba(0,0,0,.19)";
    c.setLineDash([0.55, Math.max(1.2, thickness * 0.65) - 0.55]);
    c.stroke();
  }
  c.fillStyle = "#514033";
  c.beginPath();
  c.arc(x, bottom, 1.5, 0, Math.PI * 2);
  c.fill();
  c.restore();
}
