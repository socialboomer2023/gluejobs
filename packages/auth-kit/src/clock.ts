interface Db { query(text: string, params?: unknown[]): Promise<{ rows: any[] }> }

/** The time of the database, which is the same for all instances. Tests move it with `skewMs`; nothing else may. */
export class DbClock {
  constructor(private readonly skewMs: () => number = () => 0) {}
  async now(db: Db): Promise<Date> { return new Date((await db.query('select clock_timestamp() as now')).rows[0].now.getTime() + this.skewMs()); }
}
