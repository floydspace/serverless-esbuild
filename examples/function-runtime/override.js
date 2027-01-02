module.exports.handler = async (event) => {
  let { message } = event;
  message ??= 'hello';
  return message;
};
