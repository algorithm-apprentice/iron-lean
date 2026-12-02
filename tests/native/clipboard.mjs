import { execFileSync } from 'node:child_process';

const script = `
ObjC.import('AppKit');
function run([command]) {
  const clipboard = $.NSPasteboard.generalPasteboard;
  const changeCount = Number(clipboard.changeCount);
  if (command === 'read') {
    return JSON.stringify({ changeCount, text: ObjC.unwrap(clipboard.stringForType($.NSPasteboardTypeString)) });
  }
  if (command === 'snapshot') {
    const items = (ObjC.unwrap(clipboard.pasteboardItems) || []).map(item =>
      ObjC.unwrap(item.types).map(type => {
        const data = ObjC.unwrap(item.dataForType(type).base64EncodedStringWithOptions(0));
        if (typeof data !== 'string') throw Error('A clipboard item could not be preserved.');
        return [ObjC.unwrap(type), data];
      }));
    if (Number(clipboard.changeCount) !== changeCount) throw Error('The clipboard changed while taking its snapshot.');
    return JSON.stringify(items);
  }
  const data = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
  const { snapshot, lastWrite } = JSON.parse(ObjC.unwrap($.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding)));
  const restored = $.NSMutableArray.alloc.init;
  for (const types of snapshot) {
    const item = $.NSPasteboardItem.alloc.init;
    for (const [type, data] of types) {
      if (!item.setDataForType($.NSData.alloc.initWithBase64EncodedStringOptions($(data), 0), $(type))) {
        throw Error('A saved clipboard item could not be rebuilt.');
      }
    }
    restored.addObject(item);
  }
  if (ObjC.unwrap(clipboard.stringForType($.NSPasteboardTypeString)) !== lastWrite.text ||
      Number(clipboard.changeCount) !== lastWrite.changeCount) {
    return JSON.stringify('replaced');
  }
  clipboard.clearContents;
  if (snapshot.length && !clipboard.writeObjects(restored)) throw Error('Could not restore the clipboard.');
  return JSON.stringify('restored');
}
`;

export function clipboard(command, input) {
  return JSON.parse(
    execFileSync(
      '/usr/bin/osascript',
      ['-l', 'JavaScript', '-e', script, command],
      {
        encoding: 'utf8',
        input: input && JSON.stringify(input),
        maxBuffer: 8 * 1024 * 1024,
      },
    ),
  );
}
