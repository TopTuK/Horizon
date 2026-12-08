import { MONTH_W } from '../../lib/calendar'

/** Name column. The two date columns sit beside it and stay frozen with it. */
export const NAME_W = 280
export const DATE_W = 96
export const LABEL_W = NAME_W + DATE_W * 2

export const gridStyle = {
  backgroundImage: 'linear-gradient(to right, rgb(39 39 42 / 0.8) 1px, transparent 1px)',
  backgroundSize: `${MONTH_W}px 100%`,
}
