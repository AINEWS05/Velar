import { describeWays } from '../../ways/describe-ways'

describeWays('inside another command (1 of 3)', (w, k) => w.group === 'here' && k % 3 === 0)
