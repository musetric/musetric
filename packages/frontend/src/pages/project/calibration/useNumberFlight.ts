import { type RefObject, useRef, useState } from 'react';
import { handleNumberSize } from './HandleNumber.js';
import { mix } from './picture/motion.js';
import { type NumberFlight } from './picture/timingPlayer.js';

export type NumberFlightView = {
  aroundRef: RefObject<HTMLDivElement | null>;
  numberRef: RefObject<HTMLDivElement | null>;
  flyingRef: RefObject<HTMLDivElement | null>;
  flies: boolean;
  fly: (flight: NumberFlight, canvas: HTMLCanvasElement) => void;
};

export const useNumberFlight = (onLand: () => void): NumberFlightView => {
  const [flies, setFlies] = useState(false);
  const aroundRef = useRef<HTMLDivElement>(null);
  const numberRef = useRef<HTMLDivElement>(null);
  const flyingRef = useRef<HTMLDivElement>(null);
  return {
    aroundRef,
    numberRef,
    flyingRef,
    flies,
    fly: (flight, canvas) => {
      const { share } = flight;
      if (share >= 1) {
        setFlies(false);
        onLand();
        return;
      }
      const moved = flyingRef.current;
      const place = aroundRef.current?.getBoundingClientRect();
      const to = numberRef.current?.getBoundingClientRect();
      if (share <= 0 || !moved || !place || !to) {
        return;
      }
      setFlies(true);
      const from = canvas.getBoundingClientRect();
      const x = mix(from.left + flight.x, to.left + to.width / 2, share);
      const y = mix(from.top + flight.y, to.top + to.height / 2, share);
      const size = mix(flight.size / handleNumberSize.value, 1, share);
      moved.style.transform = `translate(${x - place.left}px, ${y - place.top}px) translate(-50%, -50%) scale(${size})`;
    },
  };
};
