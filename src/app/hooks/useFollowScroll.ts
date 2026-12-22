import { useCallback, useLayoutEffect, useRef } from 'react';

// Keep following new entries until the reader scrolls up to inspect history.
export function useFollowScroll() {
  const ref = useRef<HTMLDivElement>(null);
  const following = useRef(true);

  const followLatest = useCallback(() => {
    const pane = ref.current;
    if (!pane || !following.current) return;

    // Don't scroll a keyboard user's current action out of view.
    const focused = document.activeElement;
    if (
      focused &&
      focused !== pane &&
      pane.contains(focused) &&
      focused.matches(':focus-visible') &&
      focused.getBoundingClientRect().bottom > pane.getBoundingClientRect().top
    )
      return;

    pane.scrollTop = pane.scrollHeight;
  }, []);

  useLayoutEffect(() => {
    const pane = ref.current;
    if (!pane) return;

    const trackPosition = () => {
      following.current = pane.scrollHeight - pane.scrollTop - pane.clientHeight <= 8;
    };

    // Opening details can change the scroll range without scrolling the pane.
    const disclosures = new MutationObserver(trackPosition);
    disclosures.observe(pane, { subtree: true, attributeFilter: ['aria-expanded'] });
    const resize = new ResizeObserver(() => {
      followLatest();
      trackPosition();
    });
    resize.observe(pane);
    pane.addEventListener('scroll', trackPosition);
    return () => {
      disclosures.disconnect();
      resize.disconnect();
      pane.removeEventListener('scroll', trackPosition);
    };
  }, [followLatest]);

  return { ref, followLatest };
}
