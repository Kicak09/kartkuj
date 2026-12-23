/**
 * Na iPhonie klawiatura zasłania dół strony, a wysokość okna się nie zmienia.
 * Widoczny obszar trafia do zmiennych CSS, żeby okna z formularzami mieściły się nad klawiaturą.
 */
export function watchViewport(): void {
  const view = window.visualViewport;
  if (!view) return;
  const update = (): void => {
    // Powiększenie dwoma palcami też zmniejsza widoczny obszar, ale to nie klawiatura.
    if (view.scale > 1.05) return;
    const { style, classList } = document.documentElement;
    const hidden = Math.max(0, innerHeight - view.height - view.offsetTop);
    style.setProperty('--view-top', `${view.offsetTop}px`);
    style.setProperty('--view-bottom', `${hidden}px`);
    style.setProperty('--view-height', `${view.height}px`);
    classList.toggle('low-view', view.height < 330);
  };
  view.addEventListener('resize', update);
  view.addEventListener('scroll', update);
  update();
}
