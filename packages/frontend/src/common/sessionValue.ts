import { type z } from 'zod';

export type SessionValue<Value> = {
  read: () => Value | undefined;
  write: (value: Value) => void;
  drop: () => void;
};

export const createSessionValue = <Value>(
  storageKey: string,
  schema: z.ZodType<Value>,
): SessionValue<Value> => ({
  read: () => {
    try {
      const raw = sessionStorage.getItem(storageKey);
      return raw ? schema.safeParse(JSON.parse(raw)).data : undefined;
    } catch (error) {
      console.error(`Failed to read ${storageKey}`, error);
      return undefined;
    }
  },
  write: (value) => {
    try {
      sessionStorage.setItem(storageKey, JSON.stringify(schema.parse(value)));
    } catch (error) {
      console.error(`Failed to keep ${storageKey}`, error);
    }
  },
  drop: () => {
    try {
      sessionStorage.removeItem(storageKey);
    } catch (error) {
      console.error(`Failed to drop ${storageKey}`, error);
    }
  },
});
