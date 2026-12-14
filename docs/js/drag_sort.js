export const DRAG_HANDLE_SVG = `<svg viewBox="0 0 12 16" width="12" height="16" fill="currentColor" aria-hidden="true"><circle cx="3.5" cy="3" r="1.25"/><circle cx="8.5" cy="3" r="1.25"/><circle cx="3.5" cy="8" r="1.25"/><circle cx="8.5" cy="8" r="1.25"/><circle cx="3.5" cy="13" r="1.25"/><circle cx="8.5" cy="13" r="1.25"/></svg>`;

export function enableDragSort(
  container,
  {
    itemSelector,
    handleSelector = ".drag-handle",
    ignoreSelector = "button, a, input, select, textarea",
    axis = "y",
    onReorder
  }
) {
  if (!container || typeof onReorder !== "function") return () => {};

  let drag = null;
  let suppressClickUntil = 0;

  function getItems() {
    return Array.from(container.querySelectorAll(itemSelector));
  }

  function cleanupDrag() {
    if (!drag) return;
    window.removeEventListener("pointermove", onPointerMove);
    window.removeEventListener("pointerup", onPointerUp);
    window.removeEventListener("pointercancel", onPointerCancel);
    if (drag.ghost) {
      drag.ghost.remove();
    }
    drag.item.classList.remove("is-drag-placeholder");
    document.body.classList.remove("is-dragging-sort");
    drag = null;
  }

  function activateDrag(e) {
    if (!drag || drag.active) return;
    drag.active = true;
    const rect = drag.item.getBoundingClientRect();
    const ghost = drag.item.cloneNode(true);
    ghost.classList.add("drag-ghost");
    ghost.style.width = `${rect.width}px`;
    ghost.style.height = `${rect.height}px`;
    ghost.style.left = `${rect.left}px`;
    ghost.style.top = `${rect.top}px`;
    document.body.appendChild(ghost);

    drag.ghost = ghost;
    drag.rect = rect;
    drag.offsetX = drag.startX - rect.left;
    drag.offsetY = drag.startY - rect.top;

    drag.item.classList.add("is-drag-placeholder");
    document.body.classList.add("is-dragging-sort");
    moveGhost(e.clientX, e.clientY);
  }

  function moveGhost(clientX, clientY) {
    if (!drag?.ghost) return;
    const dx = axis === "y" ? 0 : clientX - drag.startX;
    const dy = clientY - drag.startY;
    drag.ghost.style.transform = `translate3d(${dx}px, ${dy}px, 0) scale(1.02)`;
  }

  function reorderDomForPointer(clientX, clientY) {
    if (!drag) return;
    const items = getItems();
    const curIdx = items.indexOf(drag.item);
    if (curIdx < 0) return;

    if (axis === "y") {
      for (let i = 0; i < items.length; i += 1) {
        const candidate = items[i];
        if (candidate === drag.item) continue;
        const r = candidate.getBoundingClientRect();
        if (curIdx < i && clientY > r.top + r.height * 0.35) {
          container.insertBefore(drag.item, candidate.nextSibling);
          break;
        }
        if (curIdx > i && clientY < r.top + r.height * 0.65) {
          container.insertBefore(drag.item, candidate);
          break;
        }
      }
    } else {
      for (let i = 0; i < items.length; i += 1) {
        const candidate = items[i];
        if (candidate === drag.item) continue;
        const r = candidate.getBoundingClientRect();
        const inside =
          clientX >= r.left &&
          clientX <= r.right &&
          clientY >= r.top &&
          clientY <= r.bottom;
        if (!inside) continue;
        if (curIdx < i) {
          container.insertBefore(drag.item, candidate.nextSibling);
        } else if (curIdx > i) {
          container.insertBefore(drag.item, candidate);
        }
        break;
      }
    }

    const updatedItems = getItems();
    const nextIdx = updatedItems.indexOf(drag.item);
    if (nextIdx >= 0) {
      drag.currentIdx = nextIdx;
    }
  }

  function onPointerMove(e) {
    if (!drag || e.pointerId !== drag.pointerId) return;
    const dist = Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY);
    if (!drag.active) {
      if (dist < 6) return;
      activateDrag(e);
    }
    e.preventDefault();
    moveGhost(e.clientX, e.clientY);
    reorderDomForPointer(e.clientX, e.clientY);
  }

  function finishDrag(shouldCommit) {
    if (!drag) return;
    const wasActive = drag.active;
    const fromIdx = drag.fromIdx;
    const toIdx = getItems().indexOf(drag.item);
    cleanupDrag();
    if (wasActive) {
      suppressClickUntil = Date.now() + 120;
      if (shouldCommit && toIdx >= 0 && toIdx !== fromIdx) {
        onReorder(fromIdx, toIdx);
      }
    }
  }

  function onPointerUp(e) {
    if (!drag || e.pointerId !== drag.pointerId) return;
    finishDrag(true);
  }

  function onPointerCancel(e) {
    if (!drag || e.pointerId !== drag.pointerId) return;
    finishDrag(false);
  }

  function onPointerDown(e) {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    const item = e.target.closest(itemSelector);
    if (!item || !container.contains(item)) return;

    const ignored = e.target.closest(ignoreSelector);
    if (ignored && ignored !== item && item.contains(ignored)) return;

    if (e.pointerType === "touch" && axis === "y" && handleSelector) {
      const onHandle = e.target.closest(handleSelector);
      if (!onHandle || !item.contains(onHandle)) return;
    }

    const items = getItems();
    const fromIdx = items.indexOf(item);
    if (fromIdx < 0 || items.length < 2) return;

    cleanupDrag();
    drag = {
      pointerId: e.pointerId,
      item,
      fromIdx,
      currentIdx: fromIdx,
      startX: e.clientX,
      startY: e.clientY,
      active: false,
      ghost: null,
      rect: null,
      offsetX: 0,
      offsetY: 0
    };

    window.addEventListener("pointermove", onPointerMove, { passive: false });
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerCancel);
  }

  function onClickCapture(e) {
    if (Date.now() < suppressClickUntil) {
      e.preventDefault();
      e.stopPropagation();
    }
  }

  container.addEventListener("pointerdown", onPointerDown);
  container.addEventListener("click", onClickCapture, true);

  return () => {
    cleanupDrag();
    container.removeEventListener("pointerdown", onPointerDown);
    container.removeEventListener("click", onClickCapture, true);
  };
}
