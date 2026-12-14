import { InMemoryPlanStore } from './memory-store'
import { describePlanStore } from './store-contract'

const A = '11111111-1111-4111-8111-111111111111'
const B = '22222222-2222-4222-8222-222222222222'

describePlanStore('in memory', async () => ({ store: new InMemoryPlanStore((id) => id === A || id === B), propertyId: A, otherPropertyId: B }))
