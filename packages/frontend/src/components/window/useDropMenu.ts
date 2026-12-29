import { type MenuProps } from '@mui/material';
import {
  type MouseEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';

const dropClickOfPress = () => {
  const watch = new AbortController();
  const options = { capture: true, signal: watch.signal };
  window.addEventListener(
    'click',
    (event) => {
      if (event.detail > 0) {
        event.preventDefault();
        event.stopPropagation();
        watch.abort();
      }
    },
    options,
  );
  window.addEventListener('pointerdown', () => watch.abort(), options);
};

export type DropMenu = {
  open: boolean;
  openMenu: (event: MouseEvent<HTMLElement>) => void;
  closeMenu: () => void;
  menuProps: Pick<MenuProps, 'anchorEl' | 'onClose' | 'slotProps'> & {
    open: boolean;
  };
};

export const useDropMenu = (): DropMenu => {
  const [anchorEl, setAnchorEl] = useState<HTMLElement>();
  const paperRef = useRef<HTMLDivElement>(null);
  const open = anchorEl !== undefined;

  const closeMenu = useCallback(() => {
    setAnchorEl(undefined);
  }, []);

  useEffect(() => {
    if (!open) {
      return undefined;
    }
    const closeByPressOutside = (event: PointerEvent) => {
      const { target } = event;
      if (target instanceof Node && paperRef.current?.contains(target)) {
        return;
      }
      closeMenu();
      dropClickOfPress();
    };
    window.addEventListener('pointerdown', closeByPressOutside, true);
    return () => {
      window.removeEventListener('pointerdown', closeByPressOutside, true);
    };
  }, [open, closeMenu]);

  return {
    open,
    openMenu: (event) => {
      setAnchorEl(event.currentTarget);
    },
    closeMenu,
    menuProps: {
      anchorEl,
      open,
      onClose: closeMenu,
      slotProps: {
        root: { sx: { pointerEvents: 'none' } },
        paper: { ref: paperRef, sx: { pointerEvents: 'auto' } },
      },
    },
  };
};
