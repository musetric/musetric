const storageKey = 'musetric.monitoring.headphones';

export const loadHeadphonesAnswer = (): boolean => {
  try {
    return localStorage.getItem(storageKey) === 'on';
  } catch (error) {
    console.error('Failed to load the answer about headphones', error);
    return false;
  }
};

export const saveHeadphonesAnswer = (): void => {
  try {
    localStorage.setItem(storageKey, 'on');
  } catch (error) {
    console.error('Failed to keep the answer about headphones', error);
  }
};
