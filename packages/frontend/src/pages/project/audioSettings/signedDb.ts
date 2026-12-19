export const signedDb = (db: number) => `${db > 0 ? '+' : ''}${db.toFixed(1)}`;
