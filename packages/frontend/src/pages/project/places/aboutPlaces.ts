const storageKey = 'musetric.places.about';

export const loadAboutPlacesRead = (): boolean => {
  try {
    return localStorage.getItem(storageKey) === 'read';
  } catch (error) {
    console.error('Failed to load whether the words were read', error);
    return false;
  }
};

export const saveAboutPlacesRead = (): void => {
  try {
    localStorage.setItem(storageKey, 'read');
  } catch (error) {
    console.error('Failed to keep that the words were read', error);
  }
};
