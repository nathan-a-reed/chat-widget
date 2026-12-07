declare module 'virtual:protocol-validators' {
  type Validator = (data: unknown) => boolean;
  export const validateClientMessage: Validator;
  export const validateServerMessage: Validator;
}
