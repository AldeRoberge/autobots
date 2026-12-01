// @ts-check
// Clicking the robot logo (top left) makes it blink, or every so often wink.
const brand = document.querySelector('.brand');
if (brand) {
  brand.addEventListener('click', () => {
    brand.classList.remove('blink', 'wink');
    void /** @type {HTMLElement} */ (brand).offsetWidth; // restart the animation if clicked again quickly
    brand.classList.add(Math.random() < 0.35 ? 'wink' : 'blink');
  });
  brand.addEventListener('animationend', () => brand.classList.remove('blink', 'wink'));
}
