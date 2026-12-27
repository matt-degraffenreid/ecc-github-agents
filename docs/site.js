/* global document, navigator, window, Element, HTMLElement, ResizeObserver, IntersectionObserver, requestAnimationFrame, setTimeout, clearTimeout */

const INIT_PRESETS = {
  minimal: {
    command: [
      'node packages/cli/dist/bin/ecc-ci.js init \\',
      '    --target TARGET_DIR \\',
      '    --preset minimal \\',
      '    --owner OWNER \\',
      '    --ref RELEASE_COMMIT_SHA \\',
      '    --image "ghcr.io/OWNER/ecc-ci-runner@sha256:IMAGE_DIGEST"',
    ].join('\n'),
    summary: 'Generates .github/workflows/ecc-static-gates.yml and .ecc/config.json. No LLM gateway required.',
  },
  'review-only': {
    command: [
      'node packages/cli/dist/bin/ecc-ci.js init \\',
      '    --target TARGET_DIR \\',
      '    --preset review-only \\',
      '    --owner OWNER \\',
      '    --ref RELEASE_COMMIT_SHA \\',
      '    --image "ghcr.io/OWNER/ecc-ci-runner@sha256:IMAGE_DIGEST" \\',
      '    --gateway-url "https://gateway.example.com"',
    ].join('\n'),
    summary: 'Generates .github/workflows/ecc-review.yml and .ecc/config.json. Default preset.',
  },
  full: {
    command: [
      'node packages/cli/dist/bin/ecc-ci.js init \\',
      '    --target TARGET_DIR \\',
      '    --preset full \\',
      '    --owner OWNER \\',
      '    --ref RELEASE_COMMIT_SHA \\',
      '    --image "ghcr.io/OWNER/ecc-ci-runner@sha256:IMAGE_DIGEST" \\',
      '    --gateway-url "https://gateway.example.com"',
    ].join('\n'),
    summary:
      'Generates ecc-plan.yml, ecc-tdd-implement.yml, ecc-review.yml, ecc-memory-compact.yml under .github/workflows/, plus .ecc/config.json.',
  },
};

const announcer = document.getElementById('status-announcer');

function announce(message) {
  if (!announcer) {
    return;
  }
  announcer.textContent = '';
  requestAnimationFrame(() => {
    announcer.textContent = message;
  });
}

function initResponsiveNavbar() {
  const header = document.querySelector('.ns-topbar');
  const inner = header ? header.querySelector('.ns-topbar__inner') : null;
  const menu = document.getElementById('site-menu');
  const menuButton = header ? header.querySelector('.ns-menu-button') : null;
  if (!header || !inner || !menu || !menuButton) {
    return;
  }

  let lastCollapsedWidth = 0;

  function isPopoverOpen() {
    return typeof menu.matches === 'function' && menu.hasAttribute('popover') && menu.matches(':popover-open');
  }

  function updateLayout() {
    const wasWide = header.classList.contains('is-wide');
    const currentWidth = header.getBoundingClientRect().width;
    if (!wasWide && lastCollapsedWidth > 0 && currentWidth <= lastCollapsedWidth) {
      return;
    }

    const wasOpen = isPopoverOpen();
    header.classList.add('is-measuring');
    header.classList.add('is-wide');
    menu.removeAttribute('popover');

    const fits = inner.scrollWidth <= inner.clientWidth + 1;

    if (fits) {
      lastCollapsedWidth = 0;
    } else {
      header.classList.remove('is-wide');
      menu.setAttribute('popover', 'auto');
      lastCollapsedWidth = currentWidth;
      if (wasOpen && typeof menu.showPopover === 'function') {
        menu.showPopover();
      }
    }

    requestAnimationFrame(() => {
      header.classList.remove('is-measuring');
    });
  }

  // Close popover when activating an in-page anchor link in narrow layout
  menu.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target.closest('a[href^="#"]') : null;
    if (target && !header.classList.contains('is-wide') && typeof menu.hidePopover === 'function') {
      menu.hidePopover();
    }
  });

  if (typeof ResizeObserver !== 'undefined') {
    const observer = new ResizeObserver(() => {
      updateLayout();
    });
    observer.observe(header);
    observer.observe(menu);
  }

  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(() => {
      lastCollapsedWidth = 0;
      updateLayout();
    });
  }

  updateLayout();
}

function initActiveSectionTracking() {
  const navLinks = Array.from(document.querySelectorAll('.ns-nav-pill[href^="#"]'));
  if (navLinks.length === 0 || typeof IntersectionObserver === 'undefined') {
    return;
  }

  const sections = navLinks
    .map((link) => {
      const id = link.getAttribute('href');
      return id ? document.querySelector(id) : null;
    })
    .filter((el) => el !== null);

  if (sections.length === 0) {
    return;
  }

  function setActive(id) {
    for (const link of navLinks) {
      if (link.getAttribute('href') === `#${id}`) {
        link.setAttribute('aria-current', 'location');
      } else {
        link.removeAttribute('aria-current');
      }
    }
  }

  const observer = new IntersectionObserver(
    (entries) => {
      const visible = entries
        .filter((entry) => entry.isIntersecting)
        .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
      if (visible.length > 0 && visible[0].target.id) {
        setActive(visible[0].target.id);
      }
    },
    { rootMargin: '-20% 0px -65% 0px', threshold: 0 },
  );

  for (const section of sections) {
    observer.observe(section);
  }
}

function hasFocusableDescendant(element) {
  return Boolean(
    element.querySelector(
      'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ),
  );
}

function initTablists() {
  const containers = document.querySelectorAll('[data-tabs]');
  const nativeFocusgroup =
    typeof HTMLElement !== 'undefined' && Object.hasOwn(HTMLElement.prototype, 'focusGroup');

  for (const container of containers) {
    const tablist = container.querySelector('[role="tablist"]');
    if (!tablist) {
      continue;
    }
    const tabs = Array.from(tablist.querySelectorAll('[role="tab"]'));
    const panels = Array.from(container.querySelectorAll(':scope > .ns-tabpanels > [role="tabpanel"]'));
    if (tabs.length === 0 || tabs.length !== panels.length) {
      continue;
    }

    function selectTab(nextIndex, shouldFocus) {
      for (let i = 0; i < tabs.length; i += 1) {
        const tab = tabs[i];
        const panel = panels[i];
        const selected = i === nextIndex;
        tab.setAttribute('aria-selected', selected ? 'true' : 'false');
        tab.toggleAttribute('focusgroupstart', selected);
        if (!nativeFocusgroup) {
          tab.setAttribute('tabindex', selected ? '0' : '-1');
        }
        if (selected) {
          panel.hidden = false;
          if (hasFocusableDescendant(panel)) {
            panel.removeAttribute('tabindex');
          } else {
            panel.setAttribute('tabindex', '0');
          }
        } else {
          panel.hidden = 'until-found';
          panel.removeAttribute('tabindex');
        }
      }

      const activeTab = tabs[nextIndex];
      if (typeof activeTab.scrollIntoView === 'function') {
        activeTab.scrollIntoView({ block: 'nearest', inline: 'nearest', container: 'nearest' });
      }
      if (shouldFocus) {
        activeTab.focus();
      }
    }

    tabs.forEach((tab, index) => {
      tab.addEventListener('click', () => {
        selectTab(index, false);
      });

      tab.addEventListener('focus', () => {
        if (nativeFocusgroup && tab.getAttribute('aria-selected') !== 'true') {
          selectTab(index, false);
        }
      });

      tab.addEventListener('keydown', (event) => {
        if (nativeFocusgroup) {
          return;
        }
        let targetIndex = -1;
        if (event.key === 'ArrowRight') {
          targetIndex = (index + 1) % tabs.length;
        } else if (event.key === 'ArrowLeft') {
          targetIndex = (index - 1 + tabs.length) % tabs.length;
        } else if (event.key === 'Home') {
          targetIndex = 0;
        } else if (event.key === 'End') {
          targetIndex = tabs.length - 1;
        }
        if (targetIndex !== -1) {
          event.preventDefault();
          selectTab(targetIndex, true);
        }
      });
    });

    panels.forEach((panel, index) => {
      panel.addEventListener('beforematch', () => {
        selectTab(index, false);
      });
    });

    const initialIndex = Math.max(
      0,
      tabs.findIndex((tab) => tab.getAttribute('aria-selected') === 'true'),
    );
    selectTab(initialIndex, false);
  }
}

function initPresetSwitcher() {
  const chips = Array.from(document.querySelectorAll('[data-preset-chip]'));
  const codeEl = document.getElementById('init-command-code');
  const summaryEl = document.getElementById('init-preset-summary');
  if (chips.length === 0 || !codeEl || !summaryEl) {
    return;
  }

  for (const chip of chips) {
    chip.addEventListener('click', () => {
      const preset = chip.getAttribute('data-preset-chip');
      if (!preset || !Object.hasOwn(INIT_PRESETS, preset)) {
        return;
      }
      const config = INIT_PRESETS[preset];
      for (const item of chips) {
        item.setAttribute('aria-pressed', item === chip ? 'true' : 'false');
      }
      codeEl.textContent = config.command;
      summaryEl.textContent = config.summary;
      announce(`Scaffold command updated to ${preset} preset.`);
    });
  }
}

function copyTextFallback(text) {
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.className = 'visually-hidden';
  document.body.appendChild(textarea);
  textarea.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  textarea.remove();
  return ok;
}

function initCopyButtons() {
  const buttons = document.querySelectorAll('[data-copy-target]');
  const timers = new WeakMap();

  for (const button of buttons) {
    const labelSpan = button.querySelector('[data-copy-label]');
    const defaultLabel = labelSpan ? labelSpan.textContent : 'Copy command';

    button.addEventListener('click', async () => {
      const targetId = button.getAttribute('data-copy-target');
      const source = targetId ? document.getElementById(targetId) : null;
      if (!source) {
        return;
      }
      const text = source.textContent ? source.textContent.trimEnd() : '';
      if (!text) {
        return;
      }

      let copied = false;
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        try {
          await navigator.clipboard.writeText(text);
          copied = true;
        } catch {
          copied = copyTextFallback(text);
        }
      } else {
        copied = copyTextFallback(text);
      }

      if (labelSpan) {
        labelSpan.textContent = copied ? 'Copied' : 'Copy failed';
      }
      announce(copied ? 'Copied to clipboard.' : 'Unable to copy automatically.');

      const existing = timers.get(button);
      if (existing !== undefined) {
        clearTimeout(existing);
      }
      const timerId = setTimeout(() => {
        if (labelSpan) {
          labelSpan.textContent = defaultLabel;
        }
        timers.delete(button);
      }, 2000);
      timers.set(button, timerId);
    });
  }
}

window.addEventListener('DOMContentLoaded', () => {
  initResponsiveNavbar();
  initActiveSectionTracking();
  initTablists();
  initPresetSwitcher();
  initCopyButtons();
});
