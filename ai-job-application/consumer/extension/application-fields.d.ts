import type { AutofillProfile, ApplicationFieldQuestion } from '../src/autofillTypes'
export function applicationFieldInputs(profile: AutofillProfile, prompt: {questions?: ApplicationFieldQuestion[]}): {questions: (ApplicationFieldQuestion & {index:number})[]; facts:{education:number;kind:string;value:string}[]}
