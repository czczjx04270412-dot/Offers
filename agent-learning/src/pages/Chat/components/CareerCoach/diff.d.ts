declare module 'diff' {
  export function diffArrays<T>(before: T[], after: T[], options: { timeout: number }):
    { added?: boolean; removed?: boolean; count: number; value: T[] }[] | undefined
}
