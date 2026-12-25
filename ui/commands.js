// SPDX-License-Identifier: MIT
// Preserve quoted payloads and continued lines while separating pasted commands.
export function splitCommands(source){
 const commands=[];let buffer='',quote=null,stack=[],continued=false,heredoc=null,blocks=0,session=false;
 const pairs={')':'(',']':'[','}':'{'};
 for(const line of String(source).replace(/\r\n?/g,'\n').split('\n')){
  if(heredoc){buffer+='\n'+line;if(line.trim()===heredoc){heredoc=null;commands.push(buffer.trim());buffer=''}continue}
  let clean='',escaped=false;
  for(let i=0;i<line.length;i++){
   const char=line[i];
   if(escaped){clean+=char;escaped=false;continue}
   if(char==='\\'&&quote!=="'"){clean+=char;escaped=true;continue}
   if(quote){clean+=char;if(char===quote)quote=null;continue}
   if(char==='#'&&(i===0||/\s/.test(line[i-1])))break;
   if(['"',"'",'`'].includes(char)){quote=char;clean+=char;continue}
   if('([{'.includes(char))stack.push(char);
   else if(pairs[char]&&stack.at(-1)===pairs[char])stack.pop();
   clean+=char;
  }
  if(!buffer&&/^\s*[A-Za-z_]\w*=/.test(clean))session=true;
  if(/^\s*(for|while|until|if|case)\b/.test(clean))blocks++;
  if(blocks&&/(?:^|[;\s])(done|fi|esac)(?:[;\s]|$)/.test(clean))blocks--;
  if(!clean.trim()&&continued)continue;
  const nextContinued=escaped||/(?:\||&&)\s*$/.test(clean);
  if(escaped)clean=clean.slice(0,-1);
  if(!clean.trim()&&!buffer)continue;
  buffer+=(buffer?(continued?'':'\n'):'')+clean;
  continued=nextContinued;
  const here=clean.match(/<<-?\s*(['"]?)([A-Za-z_][\w-]*)\1/);
  if(here&&!quote){heredoc=here[2];continue}
  if(!quote&&!stack.length&&!continued&&!blocks&&!session){if(buffer.trim())commands.push(buffer.trim());buffer=''}
 }
 if(session&&buffer.trim()&&!quote&&!stack.length&&!heredoc&&!continued&&!blocks){commands.push(buffer.trim());buffer=''}
 if(buffer.trim()||quote||stack.length||heredoc||continued||blocks)throw new Error('这段命令还没写完，补上引号、括号或续行后再执行。');
 if(commands.some(line=>line.length>2000))throw new Error('单条命令最多 2000 字符。');
 return commands;
}
