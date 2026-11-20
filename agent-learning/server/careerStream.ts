/** Stream public reflection only. The domain publishes questions after validating the complete result. */
export class CareerVisibleStream {
  private stack: { path: string[]; kind: 'object' | 'array'; state: 'key' | 'value' | 'comma'; key: string }[] = []
  private started = false
  private inString = false
  private isKey = false
  private token = ''
  private escape = ''
  private visible = false
  private output = ''
  constructor(private emit: (delta: string) => void) {}
  push(chunk: string) {
    this.output = ''
    for (const char of chunk) this.character(char)
    if (this.output) this.emit(this.output)
  }
  private character(char: string) {
    const frame = this.stack.at(-1)
    if (this.inString) {
      if (this.escape) {
        this.escape += char; this.token += char
        if (this.escape.length === 2 && char !== 'u' || this.escape.startsWith('\\u') && this.escape.length === 6) {
          try { this.append(JSON.parse('"' + this.escape + '"')) } catch { /* final JSON validation rejects invalid escapes */ }
          this.escape = ''
        }
      } else if (char === '\\') { this.escape = char; this.token += char }
      else if (char === '"') {
        this.inString = false
        if (this.isKey && frame) { try { frame.key = JSON.parse('"' + this.token + '"') } catch { frame.key = '' } }
        else if (frame) frame.state = 'comma'
      } else { this.token += char; this.append(char) }
      return
    }
    if (!this.started) { if (char !== '{') return; this.started = true }
    if (char === '"') {
      this.inString = true; this.token = ''; this.escape = ''; this.isKey = frame?.kind === 'object' && frame.state === 'key'
      const path = frame ? [...frame.path, frame.key] : []
      this.visible = !this.isKey && path.length === 1 && path[0] === 'reflection'
    } else if (char === '{' || char === '[') {
      const path = frame ? [...frame.path, frame.key] : []
      this.stack.push({ path, kind: char === '{' ? 'object' : 'array', state: char === '{' ? 'key' : 'value', key: '' })
    } else if (char === '}' || char === ']') { this.stack.pop(); if (this.stack.at(-1)) this.stack.at(-1)!.state = 'comma' }
    else if (char === ':' && frame) frame.state = 'value'
    else if (char === ',' && frame) { frame.state = frame.kind === 'object' ? 'key' : 'value'; frame.key = '' }
  }
  private append(value: string) {
    if (!this.visible) return
    this.output += value
  }
}
