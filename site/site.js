const thaw = document.querySelector('#thaw');
const icon = document.querySelector('#desktop-icon');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const activeIcon = new Image();
activeIcon.src = 'assets/active.webp';

thaw.hidden = false;
thaw.addEventListener('click', () => {
  const next = thaw.getAttribute('aria-pressed') !== 'true';
  thaw.setAttribute('aria-pressed', String(next));
  icon.src = next ? activeIcon.src : 'assets/frozen.webp';
  if (!reducedMotion.matches) {
    icon.getAnimations().forEach(animation => animation.cancel());
    icon.animate(
      [{ opacity: .35, transform: 'scale(.87)' }, { opacity: 1, transform: 'scale(1)' }],
      { duration: 290, easing: 'cubic-bezier(.2,.65,.3,1)' },
    );
  }
});

if ('IntersectionObserver' in window && !reducedMotion.matches) {
  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      entry.target.classList.add('entered');
      observer.unobserve(entry.target);
    }
  }, { threshold: .14 });
  document.querySelectorAll('[data-enter]').forEach((element, index) => {
    element.style.setProperty('--delay', `${index % 3 * 70}ms`);
    observer.observe(element);
  });
}
