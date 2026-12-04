const STEPS: Record<string, number> = {
  ArrowRight: 1,
  ArrowDown: 1,
  ArrowLeft: -1,
  ArrowUp: -1,
};

export function radioKeyTarget(key: string, index: number, count: number): number | null {
  if (count < 1) {
    return null;
  }
  if (key === "Home") {
    return 0;
  }
  if (key === "End") {
    return count - 1;
  }
  const step = STEPS[key];
  if (step === undefined) {
    return null;
  }
  return (index + step + count) % count;
}

export function radioTabIndex(index: number, checkedIndex: number): 0 | -1 {
  return index === Math.max(checkedIndex, 0) ? 0 : -1;
}

// Attach to a role="radiogroup": arrows, Home and End move focus and selection.
export function radioGroupKeys(group: HTMLElement) {
  const onKeydown = (event: KeyboardEvent) => {
    if (event.altKey || event.ctrlKey || event.metaKey) {
      return;
    }
    const radios = [...group.querySelectorAll<HTMLElement>('[role="radio"]')];
    const index = radios.indexOf(event.target as HTMLElement);
    if (index < 0) {
      return;
    }
    const next = radioKeyTarget(event.key, index, radios.length);
    if (next === null) {
      return;
    }
    event.preventDefault();
    radios[next].focus();
    radios[next].click();
  };
  group.addEventListener("keydown", onKeydown);
  return () => group.removeEventListener("keydown", onKeydown);
}
