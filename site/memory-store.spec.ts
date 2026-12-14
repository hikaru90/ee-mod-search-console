import { InMemorySiteStore } from './memory-store'
import { describeSiteStore } from './store-contract'

const PROPERTY = '11111111-1111-4111-8111-111111111111'

describeSiteStore('in memory', async () => ({ store: new InMemorySiteStore((id) => id === PROPERTY), propertyId: PROPERTY }))
