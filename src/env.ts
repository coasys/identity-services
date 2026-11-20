export interface Env {
  DB: D1Database;
  ENVIRONMENT: string; // 'development' | 'staging' | 'production'
}

export type AppEnv = {
  Bindings: Env;
  Variables: {
    correlationId: string;
  };
};
