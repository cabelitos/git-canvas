/** Marks the page light or dark from its actual background color. */
export function followTheme() {
  const root = document.documentElement;
  const context = new OffscreenCanvas(1, 1).getContext("2d", { willReadFrequently: true });

  const update = () => {
    // Drawing the color converts any CSS color format to plain RGB.
    for (const color of ["#fff", getComputedStyle(document.body).backgroundColor]) {
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
    }
    const [red, green, blue] = context.getImageData(0, 0, 1, 1).data;
    const tone = red * 0.299 + green * 0.587 + blue * 0.114 < 128 ? "dark" : "light";
    if (root.dataset.tone !== tone) root.dataset.tone = tone;
  };

  update();
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", update);
  new MutationObserver(update).observe(root, { attributes: true });
  new MutationObserver(update).observe(document.head, { childList: true, subtree: true, characterData: true });
}
