// @ts-check
// Splash screen: the markup and animation live in index.html / app.css; this only removes it when done.
// Hard cap of 3s, click to dismiss early, and skipped entirely when the user prefers reduced motion.
const splash = document.getElementById('splash');
if (splash) {
  const done = () => splash.remove();
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) done();
  else {
    splash.addEventListener('animationend', (e) => { if (e.target === splash) done(); });
    splash.addEventListener('click', done);
    setTimeout(done, 3000);
  }
}
