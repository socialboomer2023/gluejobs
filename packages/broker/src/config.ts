import { BrokerError } from './types';

export interface KafkaConnection {
  brokers: string[];
  clientId: string;
  ssl: boolean;
}

const HOST_PORT = /^(?:[A-Za-z0-9.-]+|\[[0-9A-Fa-f:]+\]):(\d{1,5})$/;

/**
 * Reads `KAFKA_BROKERS` (comma-separated host:port, required), `KAFKA_CLIENT_ID` and `KAFKA_SSL` (`true` or `false`, default
 * false). Anything malformed is an error, not a default. Credentials are not read here: pass `sasl` to KafkaBroker from
 * wherever the deployment keeps its secrets.
 */
export function kafkaConfigFromEnv(env: Record<string, string | undefined>, defaultClientId: string): KafkaConnection {
  const brokers = (env.KAFKA_BROKERS ?? '').split(',').map((b) => b.trim()).filter(Boolean);
  if (brokers.length === 0) throw new BrokerError('INVALID', 'KAFKA_BROKERS is required, for example localhost:9092');
  for (const b of brokers) {
    const port = Number(HOST_PORT.exec(b)?.[1]);
    if (!(port >= 1 && port <= 65535)) throw new BrokerError('INVALID', 'KAFKA_BROKERS must be a comma-separated list of host:port');
  }
  const ssl = env.KAFKA_SSL ?? 'false';
  if (ssl !== 'true' && ssl !== 'false') throw new BrokerError('INVALID', 'KAFKA_SSL must be true or false');
  return { brokers, clientId: env.KAFKA_CLIENT_ID || defaultClientId, ssl: ssl === 'true' };
}
