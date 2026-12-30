import { describeWays } from '../../ways/describe-ways'

describeWays('written in every way (2 of 3)', (w, k) => w.group === 'form' && k % 3 === 1)
