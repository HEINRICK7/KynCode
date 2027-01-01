import { connectControl, contractRequired } from '../control/workspace.js';
import { connectRuntime, runtimeRequired } from '../runtime/workspace.js';
import { connectHarnessCore, eventId } from './core.js';

export { eventId };

export async function connectHarness(project: string) {
  return connectHarnessCore(project, async (id, runId) => {
    const control = await connectControl(project);
    if ((await contractRequired(project)) && !(await control.forHarness(id)))
      throw new Error('Project requires a bound agent contract.');
    await control.requireFinish(id, runId);
    await (await connectRuntime(project)).requireFinish(id, await runtimeRequired(project));
  });
}
