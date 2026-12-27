// Every image and video on the Girl page opens full screen on tap.
//
// The archive, golden-hour photos, and the private shelf already had
// their own viewer wiring (app.js / gallery.js); this binder covers
// everything else: hero and motion videos, the carousel, world and
// woods photos, living/dance/storybook clips, storybook covers,
// workshop cards, and Martha. It delegates to the shared
// window.PortalViewer (gallery.js), so close, swipe, arrow keys,
// the section bar, and native fullscreen behave the same everywhere.
//
// Private-shelf rule preserved: media inside a hidden (locked)
// container is never opened from here, and the After Dark cards keep
// their existing handler. Cast avatar (switch girl) and dialog media
// are excluded.
(() => {
  const main = document.querySelector('main');
  if (!main) return;

  const MEDIA = 'img, video';
  const GROUP_SELECTORS = [
    '.carousel__stage',
    '.motion-grid',
    '.world-grid',
    '.living-grid',
    '#goldenHourGrid',
    '#danceVideoGrid',
    '.archive-grid',
    'section'
  ].join(', ');

  function isExcluded(media) {
    if (media.closest('dialog')) return true;
    if (media.closest('#castAvatar')) return true;
    // Existing handlers own these shelves (labels, copy, filters,
    // private gating). Golden/dance *videos* have no handler, so
    // they fall through to this binder.
    if (media.closest('#archiveGrid, #afterDarkGrid')) return true;
    if (media.tagName === 'IMG' && media.closest('#goldenHourGrid')) return true;
    return false;
  }

  function isLocked(media) {
    const grid = media.closest('#afterDarkGrid');
    if (grid && grid.hidden) return true;
    return Boolean(media.closest('[hidden]'));
  }

  function captionFor(media) {
    const card = media.closest('figure, article, a, button, .living-card, .motion-card, .world-card');
    const caption = card?.querySelector(
      'figcaption, .living-card__caption, .archive-card__caption'
    );
    const strong = (caption?.querySelector('strong') || card?.querySelector('strong'))?.textContent?.trim();
    const whole = caption?.textContent?.replace(/\s+/g, ' ').trim();
    return strong || whole || '';
  }

  function itemFor(media) {
    if (media.tagName === 'VIDEO') {
      const source = media.querySelector('source');
      const src = media.currentSrc || source?.getAttribute('src') || media.getAttribute('src') || '';
      if (!src) return null;
      const inDance = Boolean(media.closest('#danceVideoGrid, #goldenHourGrid'));
      return {
        kind: 'video',
        src,
        poster: media.poster || '',
        alt: media.getAttribute('aria-label') || captionFor(media),
        label: captionFor(media),
        // Dance/golden clips carry their own music; loops stay muted.
        muted: !inDance,
        loop: true
      };
    }
    const link = media.closest('a');
    const href = link?.getAttribute('href') || '';
    const src = /\.(webp|jpe?g|png|gif|avif)(\?|#|$)/i.test(href)
      ? href
      : (media.currentSrc || media.getAttribute('src') || '');
    if (!src) return null;
    return {
      kind: 'photo',
      src,
      alt: media.getAttribute('alt') || captionFor(media),
      label: captionFor(media)
    };
  }

  function groupFor(media) {
    const container = media.closest(GROUP_SELECTORS) || main;
    /* Full set in the container, including lazy-revealed chunks
       still hidden in the grid: counter and swipe cover all of
       them, and the viewer preloads neighbors as you step.
       Locked private media stays excluded via isExcluded. */
    let peers = [...container.querySelectorAll(MEDIA)].filter(peer => {
      if (isExcluded(peer) && peer !== media) return false;
      return true;
    });
    // Golden grid mixes handled photos with binder videos: stepping
    // through the whole shelf is the point, so keep both kinds.
    if (!peers.includes(media)) peers = [media, ...peers];
    const seen = new Set();
    const items = [];
    let start = 0;
    peers.forEach(peer => {
      const item = itemFor(peer);
      if (!item) return;
      const key = `${item.kind}:${item.src}`;
      if (seen.has(key) && peer !== media) return;
      seen.add(key);
      if (peer === media) start = items.length;
      items.push(item);
    });
    return { items, start };
  }

  function openMedia(media) {
    if (!window.PortalViewer || isExcluded(media) || isLocked(media)) return false;
    const { items, start } = groupFor(media);
    if (!items.length) return false;
    window.PortalViewer.open(items, start, null);
    return true;
  }

  // Capture phase: a tap on the media itself means full screen, even
  // when the media sits inside a link (storybook covers, living
  // cards, workshop). Caption text outside the media still follows
  // the link. Carousel arrows/dots are buttons, not media, so they
  // keep working.
  main.addEventListener('click', event => {
    let media = event.target.closest?.(MEDIA);
    // Hero video sits behind the veil/copy (negative z-index), so a
    // tap on the hero lands on the section, not the video element.
    if (!media && event.target.closest?.('.hero') && !event.target.closest?.('a, button')) {
      media = main.querySelector('.hero video');
    }
    if (!media || !main.contains(media)) return;
    if (openMedia(media)) {
      event.preventDefault();
      event.stopPropagation();
    }
  }, true);

  // Standalone media gets keyboard access; media already inside a
  // link/button inherits that focus stop (Enter there follows the
  // link for covers, which is the documented escape hatch).
  main.querySelectorAll(MEDIA).forEach(media => {
    if (isExcluded(media) || media.closest('a, button')) return;
    media.tabIndex = 0;
    media.setAttribute('role', 'button');
    const label = captionFor(media) || media.getAttribute('aria-label') || media.getAttribute('alt') || 'media';
    media.setAttribute('aria-label', `Open ${label} full screen`);
    media.classList.add('fullscreen-tap');
    media.addEventListener('keydown', event => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        openMedia(media);
      }
    });
  });
  // Clickable affordance on link/button-wrapped media too.
  main.querySelectorAll(`${MEDIA}`).forEach(media => {
    if (!isExcluded(media)) media.classList.add('fullscreen-tap');
  });

  // Swipe between videos in the viewer (images already swipe via
  // viewer.js zoom). Ignore swipes that start on the native video
  // controls strip or on viewer chrome buttons.
  const dialog = document.querySelector('#galleryDialog');
  const dialogVideo = document.querySelector('#galleryVideo');
  let touchStart = null;
  dialog?.addEventListener('touchstart', event => {
    if (!dialogVideo || dialogVideo.hidden) return;
    const touch = event.changedTouches[0];
    touchStart = { x: touch.clientX, y: touch.clientY };
  }, { passive: true });
  dialog?.addEventListener('touchend', event => {
    if (!touchStart || !dialogVideo || dialogVideo.hidden) return;
    const touch = event.changedTouches[0];
    const dx = touch.clientX - touchStart.x;
    const dy = touch.clientY - touchStart.y;
    const rect = dialogVideo.getBoundingClientRect();
    const onControls = touchStart.y > rect.bottom - 64;
    touchStart = null;
    if (onControls || event.target.closest?.('button, input')) return;
    if (Math.abs(dx) > 42 && Math.abs(dx) > Math.abs(dy)) {
      window.PortalViewer?.step?.(dx < 0 ? 1 : -1);
    }
  }, { passive: true });
})();
