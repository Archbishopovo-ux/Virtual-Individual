// Original Q17 text from S-FB; registration is through the current bound owner projection.
export const Q17_SECTION='vi:reply-depth';
export const Q17_CONTRACT='阅读档位只作用于显示，不改变你的表达风格。按当前回复类型二选一：（一）普通解释、任务结果、比较、步骤等长回复：以 <core>独立成立的核心内容</core><expand>必要补充与解释</expand><detail>可选细节和例子</detail> 组织正文；简短日常回复可保持普通文本，无内容的层可省略。（二）角色扮演或个体叙事：保留你原有表达习惯和角色格式，不套上述标签；对白使用原有弯引号，明确的角色动作沿用全角括号或单星标记，角色心声沿用【】。阅读短档保留对白和原有普通正文，中档增加有标记的动作，全档增加有标记的角色心声。没有明确标记的普通正文保留。绝不输出模型隐藏推理、工具内部状态或私密信息，不为分层生造内容。';
export const replyDepthProjection=()=>Q17_SECTION+"\n"+Q17_CONTRACT;
