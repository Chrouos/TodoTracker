const activeTransitions = new WeakMap();

function frame(element, height) {
  const style = getComputedStyle(element);
  return {
    height: `${height}px`,
    minHeight: '0',
    maxHeight: 'none',
    marginTop: height ? style.marginTop : '0px',
    marginBottom: height ? style.marginBottom : '0px',
    paddingTop: height ? style.paddingTop : '0px',
    paddingBottom: height ? style.paddingBottom : '0px',
    borderTopWidth: height ? style.borderTopWidth : '0px',
    borderBottomWidth: height ? style.borderBottomWidth : '0px',
    overflow: 'clip',
  };
}

export function transitionHeight(element, update, { collapse = false, complete } = {}) {
  const from = element.getBoundingClientRect().height;
  const start = frame(element, from);
  activeTransitions.get(element)?.cancel();
  activeTransitions.delete(element);
  update();

  const to = collapse ? 0 : element.getBoundingClientRect().height;
  if (Math.abs(from - to) < 1 || matchMedia('(prefers-reduced-motion: reduce)').matches) {
    complete?.();
    return;
  }

  const animation = element.animate([start, frame(element, to)], { duration: 180, easing: 'ease-in-out' });
  activeTransitions.set(element, animation);
  animation.onfinish = () => {
    if (activeTransitions.get(element) !== animation) return;
    activeTransitions.delete(element);
    complete?.();
  };
}
