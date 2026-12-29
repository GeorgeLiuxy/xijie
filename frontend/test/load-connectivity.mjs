import {readFile} from 'node:fs/promises'
import vm from 'node:vm'
import ts from 'typescript'

const source = await readFile(new URL('../src/mobile/connectivity.ts',import.meta.url),'utf8')
const code = ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText
export async function loadConnectivity(context) {
  const network = new vm.SourceTextModule(code,{context})
  await network.link(spec => { throw new Error('Unexpected connectivity dependency ' + spec) })
  await network.evaluate()
  return network
}
