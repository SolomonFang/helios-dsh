import { TYPERT_REMOTE } from './remote.js'

export const TYPERT = {
  package: 'helios-dsh',
  face: 'host',
  schemas: [],
  get invocations() { return TYPERT_REMOTE.descriptors },
  model: {
    services: [],
    events: [],
    objects: [],
  },
}
