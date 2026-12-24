import { useEffect, useState } from 'react';

export const useLasting = (active: boolean, afterMs: number): boolean => {
  const [lasting, setLasting] = useState(false);

  useEffect(() => {
    const timer = window.setTimeout(
      () => {
        setLasting(active);
      },
      active ? afterMs : 0,
    );
    return () => {
      window.clearTimeout(timer);
    };
  }, [active, afterMs]);

  return active && lasting;
};
