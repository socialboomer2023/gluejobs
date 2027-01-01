import { useCallback, useEffect, useState } from 'react';
import { Button, Dialog, Notice, useAction } from '../shared/ui';
import { playedText } from './Safer';
import { useSession } from './session';

/** Begins the play session of somebody at a table, and asks from time to time how long it should go on. `look`: when the server says that it is time. */
export function useRealityCheck(onError: (e: unknown) => void) {
  const { api, me } = useSession();
  const [check, setCheck] = useState<{ id: string; playedMs: number }>();
  const look = useCallback(async () => {
    const { session } = await api.get('/v1/play-session');
    setCheck(session?.realityCheckDue ? { id: session.id, playedMs: session.playedMs } : undefined);
  }, [api]);
  useEffect(() => {
    if (me.status === 'active') void api.post('/v1/play-session').then(look).catch(onError);
    const minute = setInterval(() => void look().catch(() => undefined), 60_000);
    return () => clearInterval(minute);
  }, [api, look, me.status, onError]);
  const goOn = useAction(async () => { await api.post(`/v1/play-session/${check!.id}/reality-check`); setCheck(undefined); });
  const pause = useAction(async () => { await api.post(`/v1/play-session/${check!.id}/end`); setCheck(undefined); location.hash = '#/safer'; });
  const dialog = check && (
    <Dialog title="Time for a check">
      <p>You have been playing for <strong>{playedText(check.playedMs)}</strong>.</p>
      {(goOn.error ?? pause.error) && <Notice kind="error">{goOn.error ?? pause.error}</Notice>}
      <div className="actions"><Button busy={goOn.busy} onClick={() => void goOn.go()}>Go on playing</Button><Button kind="primary" busy={pause.busy} onClick={() => void pause.go()}>Stop for now</Button></div>
    </Dialog>
  );
  return { look, dialog };
}
