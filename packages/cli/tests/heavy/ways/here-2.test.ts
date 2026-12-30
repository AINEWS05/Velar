import { describeWays } from '../../ways/describe-ways'

describeWays('inside another command (2 of 3)', (w, k) => w.group === 'here' && k % 3 === 1)
