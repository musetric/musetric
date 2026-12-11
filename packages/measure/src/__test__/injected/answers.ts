const headphonesKey = 'musetric.monitoring.headphones';

export type PageAnswers = {
  headphones?: string;
  headphonesAfter?: string;
};

export const readAnswers = (forget: boolean): PageAnswers => {
  const headphones = localStorage.getItem(headphonesKey) ?? undefined;
  if (forget) {
    localStorage.removeItem(headphonesKey);
  }
  return {
    headphones,
    headphonesAfter: localStorage.getItem(headphonesKey) ?? undefined,
  };
};
