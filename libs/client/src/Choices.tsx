import "./choices.css";

type Choice = { id: string; name: string; disabled?: boolean };

export function Choices({
  label,
  value,
  choices,
  disabled,
  onChange,
}: {
  label: string;
  value: string;
  choices: Choice[];
  disabled?: boolean;
  onChange: (id: string) => void;
}) {
  return (
    <div className="flat-choices" role="group" aria-label={label}>
      {choices.map((choice) => (
        <button
          key={choice.id}
          type="button"
          value={choice.id}
          aria-pressed={choice.id === value}
          disabled={disabled || choice.disabled}
          onClick={() => {
            if (choice.id !== value) onChange(choice.id);
          }}
        >
          {choice.name}
        </button>
      ))}
    </div>
  );
}
